#!/usr/bin/env python3
"""从确认版动作生成连续审查视频。

Build one continuous review reel from the approved M2.1 action assets.
"""

from __future__ import annotations

import bisect
import json
import math
import os
import shutil
import subprocess
import tempfile
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


PROJECT_ROOT = Path(__file__).resolve().parents[1]
CHARACTER_ROOT = Path(
    os.environ.get(
        "OLA_ACTION_ASSET_ROOT",
        PROJECT_ROOT / "apps/desktop/renderer/assets/characters/giant_panda/v1",
    )
)
MANIFEST_PATH = CHARACTER_ROOT / "action_manifest.json"
OUTPUT_ROOT = Path(
    os.environ.get(
        "OLA_ACTION_PREVIEW_OUTPUT",
        PROJECT_ROOT / "tmp/action-previews/v1",
    )
)

OUTPUT_FPS = 10
CANVAS_SIZE = (480, 360)
SPRITE_SIZE = 256
SPRITE_Y = 30
CENTER_X = (CANVAS_SIZE[0] - SPRITE_SIZE) // 2
WALK_START_X = 70
WALK_DISTANCE_PX = 80
EDGE_LINE_SOURCE_X = 6
BACKGROUND = (238, 242, 245, 255)
TEXT_COLOR = (51, 65, 85, 255)
MUTED_COLOR = (148, 163, 184, 255)
ACCENT_COLOR = (46, 125, 109, 255)
FONT_PATH = Path("/System/Library/Fonts/Hiragino Sans GB.ttc")

ACTION_ORDER = [
    ("idle", "平静"),
    ("blink", "眨眼"),
    ("pick_up", "拎起"),
    ("walk", "溜达"),
    ("edge_peek", "探边"),
    ("roll", "打滚"),
    ("lie_down", "趴下"),
    ("reminder", "提醒"),
]


def load_manifest() -> dict:
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    actions = {action["actionId"]: action for action in manifest["actions"]}
    missing = [action_id for action_id, _ in ACTION_ORDER if action_id not in actions]
    if missing:
        raise RuntimeError(f"Missing actions in manifest: {', '.join(missing)}")
    return manifest


def action_map(manifest: dict) -> dict[str, dict]:
    return {action["actionId"]: action for action in manifest["actions"]}


def validate_action_assets(actions: dict[str, dict]) -> None:
    for action_id, _ in ACTION_ORDER:
        action = actions[action_id]
        expected = action["asset"]["frames"]
        paths = sorted((CHARACTER_ROOT / "actions" / action_id).glob("frame_*.png"))
        if len(paths) != expected:
            raise RuntimeError(f"{action_id}: expected {expected} frames, found {len(paths)}")
        for path in paths:
            with Image.open(path) as image:
                if image.mode != "RGBA" or image.size != (256, 256):
                    raise RuntimeError(f"Invalid action frame: {path}")

    walk = actions["walk"]
    effect = next(
        (item for item in walk.get("effects", []) if item.get("effectId") == "hind_dust_soft_puff"),
        None,
    )
    if not effect:
        raise RuntimeError("walk hind_dust_soft_puff effect is missing")
    effect_paths = sorted((CHARACTER_ROOT / "actions/walk/fx/hind_dust").glob("frame_*.png"))
    if len(effect_paths) != effect["asset"]["frames"]:
        raise RuntimeError("walk hind-dust effect frame count does not match the manifest")


@lru_cache(maxsize=None)
def load_frame(action_id: str, frame_index: int) -> Image.Image:
    path = CHARACTER_ROOT / "actions" / action_id / f"frame_{frame_index:03d}.png"
    return Image.open(path).convert("RGBA")


@lru_cache(maxsize=None)
def load_effect_frame(frame_index: int) -> Image.Image:
    path = CHARACTER_ROOT / "actions/walk/fx/hind_dust" / f"frame_{frame_index:03d}.png"
    return Image.open(path).convert("RGBA")


def load_fonts() -> tuple[ImageFont.FreeTypeFont, ImageFont.FreeTypeFont]:
    if FONT_PATH.exists():
        return (
            ImageFont.truetype(str(FONT_PATH), 20, index=0),
            ImageFont.truetype(str(FONT_PATH), 13, index=0),
        )
    return ImageFont.load_default(), ImageFont.load_default()


def draw_review_chrome(
    canvas: Image.Image,
    action_index: int,
    label: str,
    title_font: ImageFont.ImageFont,
    meta_font: ImageFont.ImageFont,
) -> None:
    draw = ImageDraw.Draw(canvas)
    counter = f"{action_index + 1}/{len(ACTION_ORDER)}"
    label_box = draw.textbbox((0, 0), label, font=title_font)
    label_width = label_box[2] - label_box[0]
    label_x = (CANVAS_SIZE[0] - label_width) // 2
    draw.text((label_x, 296), label, font=title_font, fill=TEXT_COLOR)

    counter_box = draw.textbbox((0, 0), counter, font=meta_font)
    counter_width = counter_box[2] - counter_box[0]
    draw.text((CANVAS_SIZE[0] - counter_width - 18, 302), counter, font=meta_font, fill=MUTED_COLOR)

    dot_gap = 18
    dot_radius = 4
    total_width = (len(ACTION_ORDER) - 1) * dot_gap + dot_radius * 2
    dot_start = (CANVAS_SIZE[0] - total_width) // 2 + dot_radius
    for index in range(len(ACTION_ORDER)):
        x = dot_start + index * dot_gap
        fill = ACCENT_COLOR if index == action_index else MUTED_COLOR
        radius = 5 if index == action_index else dot_radius
        draw.ellipse((x - radius, 336 - radius, x + radius, 336 + radius), fill=fill)


def compose_review_frame(
    action_id: str,
    frame_index: int,
    action_index: int,
    label: str,
    title_font: ImageFont.ImageFont,
    meta_font: ImageFont.ImageFont,
    *,
    x: int = CENTER_X,
    mirror: bool = False,
    include_walk_effect: bool = False,
) -> Image.Image:
    canvas = Image.new("RGBA", CANVAS_SIZE, BACKGROUND)
    sprite = load_frame(action_id, frame_index)

    if include_walk_effect:
        effect = load_effect_frame(frame_index)
        canvas.alpha_composite(effect, (x, SPRITE_Y))

    if mirror:
        sprite = sprite.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    canvas.alpha_composite(sprite, (x, SPRITE_Y))
    draw_review_chrome(canvas, action_index, label, title_font, meta_font)
    return canvas.convert("RGB")


class FrameWriter:
    def __init__(self, frame_root: Path, actions: dict[str, dict]) -> None:
        self.frame_root = frame_root
        self.actions = actions
        self.title_font, self.meta_font = load_fonts()
        self.frame_number = 0
        self.segments: list[dict] = []

    def write(self, image: Image.Image) -> None:
        image.save(self.frame_root / f"frame_{self.frame_number:05d}.png", optimize=False)
        self.frame_number += 1

    def append_sampled_action(
        self,
        action_id: str,
        label: str,
        action_index: int,
        duration_seconds: float,
        *,
        loop: bool = False,
        edge: str | None = None,
        frame_start: int = 0,
        frame_end: int | None = None,
    ) -> None:
        action = self.actions[action_id]
        frame_count = action["asset"]["frames"]
        source_fps = action["fps"]
        end = frame_count if frame_end is None else min(frame_end, frame_count)
        available = max(1, end - frame_start)
        output_count = max(1, round(duration_seconds * OUTPUT_FPS))
        segment_start = self.frame_number
        gait = action.get("motion", {}).get("gaitProgressByFrame", [])

        for output_index in range(output_count):
            elapsed = output_index / OUTPUT_FPS
            raw_index = math.floor(elapsed * source_fps)
            local_index = raw_index % available if loop else min(raw_index, available - 1)
            frame_index = frame_start + local_index
            x = CENTER_X
            mirror = False
            include_effect = False

            if action_id == "walk":
                progress = gait[frame_index] if frame_index < len(gait) else frame_index / max(1, frame_count - 1)
                x = WALK_START_X + round(progress * WALK_DISTANCE_PX)
                include_effect = True
            elif action_id == "edge_peek":
                if edge == "right":
                    mirror = True
                    x = CANVAS_SIZE[0] - SPRITE_SIZE + EDGE_LINE_SOURCE_X
                else:
                    x = -EDGE_LINE_SOURCE_X

            self.write(
                compose_review_frame(
                    action_id,
                    frame_index,
                    action_index,
                    label,
                    self.title_font,
                    self.meta_font,
                    x=x,
                    mirror=mirror,
                    include_walk_effect=include_effect,
                )
            )

        self.segments.append(
            {
                "actionId": action_id,
                "label": label,
                "startFrame": segment_start,
                "endFrame": self.frame_number - 1,
                "durationSeconds": output_count / OUTPUT_FPS,
                "edge": edge,
            }
        )

    def append_events(
        self,
        action_id: str,
        label: str,
        action_index: int,
        events: list[tuple[int, float]],
    ) -> None:
        cumulative: list[float] = []
        total = 0.0
        for _, duration in events:
            total += duration
            cumulative.append(total)
        output_count = max(1, round(total * OUTPUT_FPS))
        segment_start = self.frame_number

        for output_index in range(output_count):
            sample_time = min(total - 1e-6, (output_index + 0.5) / OUTPUT_FPS)
            event_index = bisect.bisect_right(cumulative, sample_time)
            frame_index = events[min(event_index, len(events) - 1)][0]
            self.write(
                compose_review_frame(
                    action_id,
                    frame_index,
                    action_index,
                    label,
                    self.title_font,
                    self.meta_font,
                )
            )

        self.segments.append(
            {
                "actionId": action_id,
                "label": label,
                "startFrame": segment_start,
                "endFrame": self.frame_number - 1,
                "durationSeconds": output_count / OUTPUT_FPS,
            }
        )


def build_timeline(writer: FrameWriter) -> None:
    writer.append_sampled_action("idle", "平静", 0, 2.4, loop=True)
    writer.append_sampled_action("blink", "眨眼", 1, 0.7)

    pick_up = writer.actions["pick_up"]
    press_hold = pick_up["playback"]["pressHold"]
    pick_events: list[tuple[int, float]] = [(0, press_hold["startDelayMs"] / 1000)]
    pick_events.extend((frame_index, 0.1) for frame_index in range(0, 10))
    hold_indexes = press_hold["holdFrameIndexes"]
    hold_durations = press_hold.get("holdFrameDurationsMs")
    if not isinstance(hold_durations, list) or len(hold_durations) != len(hold_indexes):
        hold_durations = [press_hold["holdFrameDurationMs"]] * len(hold_indexes)
    pick_events.extend(
        (frame_index, frame_duration_ms / 1000)
        for frame_index, frame_duration_ms in zip(hold_indexes, hold_durations)
    )
    pick_events.extend((frame_index, 0.1) for frame_index in range(38, 44))
    writer.append_events("pick_up", "拎起", 2, pick_events)

    writer.append_sampled_action("walk", "溜达", 3, 10.0)
    writer.append_sampled_action("edge_peek", "探边 · 左侧", 4, 7.0, edge="left")
    writer.append_sampled_action(
        "edge_peek",
        "探边 · 右侧镜像",
        4,
        3.0,
        edge="right",
        frame_start=6,
        frame_end=18,
    )
    writer.append_sampled_action("roll", "打滚", 5, 6.6)

    lie_events: list[tuple[int, float]] = [(frame_index, 0.2) for frame_index in range(13)]
    lie_events.extend((12, 0.2) for _ in range(8))
    lie_events.extend((frame_index, 0.2) for frame_index in (9, 10, 11, 12))
    lie_events.extend((12, 0.2) for _ in range(5))
    lie_events.extend(
        (frame_index, 0.2)
        for frame_index in (9, 10, 13, 14, 15, 14, 13, 13, 14, 15, 14, 13, 11, 12)
    )
    lie_events.extend((12, 0.2) for _ in range(6))
    writer.append_events("lie_down", "趴下 · 眨眼与小睡", 6, lie_events)

    writer.append_sampled_action("reminder", "提醒", 7, 1.8)
    writer.append_events(
        "idle",
        "平静",
        0,
        [(0, 0.3), (1, 0.3), (2, 0.3), (1, 0.2), (0, 0.5)],
    )


def render_outputs(frame_root: Path, output_root: Path) -> None:
    mp4_path = output_root / "all_actions_continuous_preview.mp4"
    gif_path = output_root / "all_actions_continuous_preview.gif"

    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-framerate",
            str(OUTPUT_FPS),
            "-i",
            str(frame_root / "frame_%05d.png"),
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            str(mp4_path),
        ],
        check=True,
    )
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-framerate",
            str(OUTPUT_FPS),
            "-i",
            str(frame_root / "frame_%05d.png"),
            "-filter_complex",
            (
                "fps=10,scale=400:-2:flags=lanczos,split[s0][s1];"
                "[s0]palettegen=max_colors=192:stats_mode=diff[p];"
                "[s1][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle"
            ),
            "-loop",
            "0",
            str(gif_path),
        ],
        check=True,
    )


def main() -> None:
    manifest = load_manifest()
    actions = action_map(manifest)
    validate_action_assets(actions)
    OUTPUT_ROOT.mkdir(parents=True, exist_ok=True)

    frame_root = Path(tempfile.mkdtemp(prefix="ola-pet-all-actions-"))
    try:
        writer = FrameWriter(frame_root, actions)
        build_timeline(writer)
        render_outputs(frame_root, OUTPUT_ROOT)
        metadata = {
            "status": "review-only-not-an-app-asset",
            "sourceManifest": str(MANIFEST_PATH.relative_to(PROJECT_ROOT)),
            "outputFps": OUTPUT_FPS,
            "canvas": list(CANVAS_SIZE),
            "frameCount": writer.frame_number,
            "durationSeconds": writer.frame_number / OUTPUT_FPS,
            "segments": writer.segments,
            "notes": [
                "Action labels and progress dots exist only in this review reel.",
                "The lie_down hold is condensed to show its blink and sleep beats without a 60-second wait.",
                "The right edge_peek segment is a mirrored peak/hold excerpt after the full left cycle.",
            ],
        }
        (OUTPUT_ROOT / "preview_manifest.json").write_text(
            json.dumps(metadata, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        print(f"Wrote {OUTPUT_ROOT / 'all_actions_continuous_preview.gif'}")
        print(f"Wrote {OUTPUT_ROOT / 'all_actions_continuous_preview.mp4'}")
        print(f"Frames: {writer.frame_number}, duration: {writer.frame_number / OUTPUT_FPS:.1f}s")
    finally:
        shutil.rmtree(frame_root, ignore_errors=True)


if __name__ == "__main__":
    main()
