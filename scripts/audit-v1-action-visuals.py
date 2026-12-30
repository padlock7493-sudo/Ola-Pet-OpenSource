#!/usr/bin/env python3
"""Generate read-only visual QA artifacts for the frozen V1 PNG actions."""

from __future__ import annotations

import json
import math
import os
import shutil
from collections import deque
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFilter, ImageFont


PROJECT_ROOT = Path(__file__).resolve().parents[1]
ASSET_ROOT = Path(
    os.environ.get(
        "OLA_ACTION_ASSET_ROOT",
        PROJECT_ROOT / "apps/desktop/renderer/assets/characters/giant_panda/v1",
    )
).resolve()
MANIFEST_PATH = ASSET_ROOT / "action_manifest.json"
OUTPUT_ROOT = Path(
    os.environ.get(
        "OLA_ACTION_QA_OUTPUT",
        PROJECT_ROOT / "diagnostics/v1-action-qa",
    )
).resolve()
SHEET_ROOT = OUTPUT_ROOT / "contact-sheets"
ANIMATION_ROOT = OUTPUT_ROOT / "animations"
FONT_PATH = Path("/System/Library/Fonts/Hiragino Sans GB.ttc")

ACTION_ORDER = (
    "idle",
    "blink",
    "pick_up",
    "walk",
    "typing",
    "white_flag",
    "edge_peek",
    "roll",
    "lie_down",
    "reminder",
)
BACKGROUND_SPECS = (
    ("white", (246, 247, 245, 255)),
    ("dark", (30, 34, 39, 255)),
    ("checker", None),
    ("teal", (16, 126, 132, 255)),
)
ALPHA_THRESHOLD = 24
COMPONENT_THRESHOLD = 48


def load_font(size: int) -> ImageFont.ImageFont:
    if FONT_PATH.exists():
        return ImageFont.truetype(str(FONT_PATH), size, index=0)
    return ImageFont.load_default()


def load_manifest() -> dict[str, Any]:
    return json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))


def action_map(manifest: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {action["actionId"]: action for action in manifest["actions"]}


def frame_paths(action: dict[str, Any]) -> list[Path]:
    path_pattern = action["asset"]["path"]
    folder = ASSET_ROOT / Path(path_pattern).parent
    return [folder / f"frame_{index:03d}.png" for index in range(action["asset"]["frames"])]


def load_frames(action: dict[str, Any]) -> list[Image.Image]:
    frames: list[Image.Image] = []
    for path in frame_paths(action):
        if not path.exists():
            raise FileNotFoundError(path)
        with Image.open(path) as source:
            if source.mode != "RGBA" or source.size != (256, 256):
                raise ValueError(f"Invalid V1 frame: {path}")
            frames.append(source.copy())
    return frames


def checkerboard(size: tuple[int, int], cell: int = 12) -> Image.Image:
    image = Image.new("RGBA", size, (244, 244, 244, 255))
    draw = ImageDraw.Draw(image)
    colors = ((239, 239, 239, 255), (211, 214, 216, 255))
    for y in range(0, size[1], cell):
        for x in range(0, size[0], cell):
            color = colors[((x // cell) + (y // cell)) % 2]
            draw.rectangle((x, y, min(x + cell - 1, size[0]), min(y + cell - 1, size[1])), fill=color)
    return image


def background(name: str, color: tuple[int, int, int, int] | None, size: tuple[int, int]) -> Image.Image:
    if name == "checker":
        return checkerboard(size)
    if color is None:
        raise ValueError(f"Missing color for {name}")
    return Image.new("RGBA", size, color)


def compose_sprite(
    sprite: Image.Image,
    background_name: str,
    background_color: tuple[int, int, int, int] | None,
    size: int,
    *,
    effect: Image.Image | None = None,
    mirror: bool = False,
) -> Image.Image:
    sprite_image = sprite
    effect_image = effect
    if mirror:
        sprite_image = sprite_image.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        if effect_image is not None:
            effect_image = effect_image.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    native_size = sprite_image.size
    canvas = background(background_name, background_color, native_size)
    if effect_image is not None:
        canvas.alpha_composite(effect_image)
    canvas.alpha_composite(sprite_image)
    if native_size != (size, size):
        return canvas.convert("RGB").resize((size, size), Image.Resampling.LANCZOS).convert("RGBA")
    return canvas


def load_walk_effects(action: dict[str, Any]) -> list[Image.Image] | None:
    effects = action.get("effects", [])
    if not effects:
        return None
    asset = effects[0]["asset"]
    folder = ASSET_ROOT / Path(asset["path"]).parent
    frames: list[Image.Image] = []
    for index in range(asset["frames"]):
        path = folder / f"frame_{index:03d}.png"
        with Image.open(path) as source:
            frames.append(source.convert("RGBA"))
    return frames


def build_contact_sheet(
    action_id: str,
    frames: list[Image.Image],
    effects: list[Image.Image] | None,
) -> Path:
    columns = 10
    tile_size = 128
    label_height = 22
    group_gap = 18
    header_height = 54
    groups = math.ceil(len(frames) / columns)
    row_height = tile_size + label_height
    group_height = len(BACKGROUND_SPECS) * row_height + group_gap
    sheet_size = (columns * tile_size, header_height + groups * group_height)
    sheet = Image.new("RGB", sheet_size, (24, 27, 31))
    draw = ImageDraw.Draw(sheet)
    title_font = load_font(22)
    label_font = load_font(12)
    draw.text((16, 14), f"{action_id} | V1 PNG visual QA | {len(frames)} frames", font=title_font, fill=(245, 246, 247))

    for group_index in range(groups):
        start = group_index * columns
        end = min(start + columns, len(frames))
        group_y = header_height + group_index * group_height
        for background_index, (background_name, background_color) in enumerate(BACKGROUND_SPECS):
            row_y = group_y + background_index * row_height
            for column, frame_index in enumerate(range(start, end)):
                x = column * tile_size
                effect = effects[frame_index] if effects else None
                tile = compose_sprite(
                    frames[frame_index],
                    background_name,
                    background_color,
                    tile_size,
                    effect=effect,
                ).convert("RGB")
                sheet.paste(tile, (x, row_y))
                label_color = (235, 237, 239) if background_name == "dark" else (34, 39, 43)
                label = f"{frame_index:02d} {background_name}"
                ImageDraw.Draw(sheet).text(
                    (x + 5, row_y + tile_size - 17),
                    label,
                    font=label_font,
                    fill=label_color,
                    stroke_width=2,
                    stroke_fill=(24, 27, 31) if background_name == "dark" else (246, 247, 245),
                )

    output_path = SHEET_ROOT / f"{action_id}_multi_background.png"
    sheet.save(output_path, optimize=True)
    return output_path


def animation_panel(
    sprite: Image.Image,
    *,
    effect: Image.Image | None = None,
    mirror: bool = False,
) -> Image.Image:
    panel_size = 160
    canvas = Image.new("RGB", (panel_size * 2, panel_size * 2), (28, 31, 35))
    for index, (name, color) in enumerate(BACKGROUND_SPECS):
        panel = compose_sprite(sprite, name, color, panel_size, effect=effect, mirror=mirror)
        x = (index % 2) * panel_size
        y = (index // 2) * panel_size
        canvas.paste(panel.convert("RGB"), (x, y))
    return canvas


def save_animation(
    action_id: str,
    frames: list[Image.Image],
    fps: int,
    effects: list[Image.Image] | None,
    *,
    mirror: bool = False,
) -> Path:
    animation_frames = [
        animation_panel(
            frame,
            effect=effects[index] if effects else None,
            mirror=mirror,
        )
        for index, frame in enumerate(frames)
    ]
    suffix = "_mirrored" if mirror else ""
    output_path = ANIMATION_ROOT / f"{action_id}{suffix}_multi_background.gif"
    frame_duration = max(20, round(1000 / max(1, fps)))
    animation_frames[0].save(
        output_path,
        save_all=True,
        append_images=animation_frames[1:],
        duration=frame_duration,
        loop=0,
        disposal=2,
        optimize=False,
    )
    return output_path


def connected_components(alpha: Image.Image, threshold: int) -> list[dict[str, Any]]:
    width, height = alpha.size
    pixels = alpha.tobytes()
    visited = bytearray(width * height)
    components: list[dict[str, Any]] = []
    neighbors = ((-1, -1), (0, -1), (1, -1), (-1, 0), (1, 0), (-1, 1), (0, 1), (1, 1))

    for start in range(width * height):
        if visited[start] or pixels[start] < threshold:
            continue
        queue: deque[int] = deque((start,))
        visited[start] = 1
        area = 0
        min_x = width
        min_y = height
        max_x = 0
        max_y = 0
        while queue:
            index = queue.popleft()
            x = index % width
            y = index // width
            area += 1
            min_x = min(min_x, x)
            min_y = min(min_y, y)
            max_x = max(max_x, x)
            max_y = max(max_y, y)
            for dx, dy in neighbors:
                nx = x + dx
                ny = y + dy
                if nx < 0 or ny < 0 or nx >= width or ny >= height:
                    continue
                neighbor = ny * width + nx
                if not visited[neighbor] and pixels[neighbor] >= threshold:
                    visited[neighbor] = 1
                    queue.append(neighbor)
        components.append({"area": area, "bbox": [min_x, min_y, max_x + 1, max_y + 1]})

    return sorted(components, key=lambda item: item["area"], reverse=True)


def border_pixel_count(alpha: Image.Image, threshold: int) -> int:
    width, height = alpha.size
    pixels = alpha.load()
    count = 0
    for x in range(width):
        count += int(pixels[x, 0] >= threshold)
        count += int(pixels[x, height - 1] >= threshold)
    for y in range(1, height - 1):
        count += int(pixels[0, y] >= threshold)
        count += int(pixels[width - 1, y] >= threshold)
    return count


def frame_metrics(frame: Image.Image, frame_index: int) -> dict[str, Any]:
    alpha = frame.getchannel("A")
    threshold_mask = alpha.point(lambda value: 255 if value >= ALPHA_THRESHOLD else 0)
    bbox = threshold_mask.getbbox()
    components = connected_components(alpha, COMPONENT_THRESHOLD)
    tiny_components = [component for component in components[1:] if component["area"] <= 16]
    non_main_components = components[1:]
    semi_transparent = 0
    white_matte = 0
    detached_white_matte = 0
    yellow_matte = 0
    green_matte = 0
    frame_pixels = list(frame.getdata())
    opaque_white = Image.new("L", frame.size)
    opaque_white.putdata([
        255 if alpha_value == 255 and min(red, green, blue) > 210 else 0
        for red, green, blue, alpha_value in frame_pixels
    ])
    near_opaque_white = opaque_white.filter(ImageFilter.MaxFilter(11)).tobytes()
    for pixel_index, (red, green, blue, alpha_value) in enumerate(frame_pixels):
        if not 8 <= alpha_value <= 240:
            continue
        semi_transparent += 1
        is_near_white = (
            min(red, green, blue) > 225 and max(red, green, blue) - min(red, green, blue) < 18
        )
        white_matte += int(is_near_white)
        detached_white_matte += int(is_near_white and near_opaque_white[pixel_index] == 0)
        yellow_matte += int(
            red > blue + 20 and green > blue + 20 and abs(red - green) < 45
        )
        green_matte += int(green > red + 12 and green > blue + 12)
    return {
        "frame": frame_index,
        "bbox": list(bbox) if bbox else None,
        "visiblePixels": sum(1 for value in alpha.getdata() if value >= ALPHA_THRESHOLD),
        "borderPixels": border_pixel_count(alpha, ALPHA_THRESHOLD),
        "componentCount": len(components),
        "nonMainComponents": non_main_components[:8],
        "tinyComponents": tiny_components[:16],
        "semiTransparentPixels": semi_transparent,
        "whiteMattePixels": white_matte,
        "detachedWhiteMattePixels": detached_white_matte,
        "yellowMattePixels": yellow_matte,
        "greenMattePixels": green_matte,
    }


def action_metrics(action_id: str, frames: list[Image.Image]) -> dict[str, Any]:
    metrics = [frame_metrics(frame, index) for index, frame in enumerate(frames)]
    border_frames = [item["frame"] for item in metrics if item["borderPixels"]]
    tiny_component_frames = [item["frame"] for item in metrics if item["tinyComponents"]]
    center_shifts: list[tuple[int, float]] = []
    area_ratios: list[tuple[int, float]] = []
    semi_transparent = sum(item["semiTransparentPixels"] for item in metrics)
    white_matte = sum(item["whiteMattePixels"] for item in metrics)
    detached_white_matte = sum(item["detachedWhiteMattePixels"] for item in metrics)
    yellow_matte = sum(item["yellowMattePixels"] for item in metrics)
    green_matte = sum(item["greenMattePixels"] for item in metrics)

    for previous, current in zip(metrics, metrics[1:]):
        if previous["bbox"] and current["bbox"]:
            prev_bbox = previous["bbox"]
            curr_bbox = current["bbox"]
            prev_center = ((prev_bbox[0] + prev_bbox[2]) / 2, (prev_bbox[1] + prev_bbox[3]) / 2)
            curr_center = ((curr_bbox[0] + curr_bbox[2]) / 2, (curr_bbox[1] + curr_bbox[3]) / 2)
            shift = math.dist(prev_center, curr_center)
            center_shifts.append((current["frame"], round(shift, 2)))
        previous_area = previous["visiblePixels"]
        current_area = current["visiblePixels"]
        if previous_area and current_area:
            ratio = max(previous_area, current_area) / min(previous_area, current_area)
            area_ratios.append((current["frame"], round(ratio, 3)))

    return {
        "actionId": action_id,
        "frameCount": len(frames),
        "borderContactFrames": border_frames,
        "tinyComponentFrames": tiny_component_frames,
        "edgeColorHints": {
            "semiTransparentPixels": semi_transparent,
            "whiteMatteRatio": round(white_matte / semi_transparent, 4) if semi_transparent else 0,
            "detachedWhiteMattePixels": detached_white_matte,
            "detachedWhiteMatteRatio": (
                round(detached_white_matte / semi_transparent, 6) if semi_transparent else 0
            ),
            "yellowMatteRatio": round(yellow_matte / semi_transparent, 4) if semi_transparent else 0,
            "greenMatteRatio": round(green_matte / semi_transparent, 4) if semi_transparent else 0,
        },
        "largestCenterShifts": sorted(center_shifts, key=lambda item: item[1], reverse=True)[:8],
        "largestAreaRatios": sorted(area_ratios, key=lambda item: item[1], reverse=True)[:8],
        "frames": metrics,
        "reviewNotes": {
            "borderContact": "Expected only when the approved artwork intentionally meets a canvas edge.",
            "components": "Shadows, paws, Z symbols and edge-peek elements may be valid separate components.",
            "motion": "Large center or area changes are review hints, not automatic failures.",
        },
    }


def write_markdown_report(results: list[dict[str, Any]], outputs: list[dict[str, str]]) -> None:
    lines = [
        "# Ola Pet V1 Action Visual QA",
        "",
        "This report is generated from the frozen runtime PNG files. It does not modify them.",
        "",
        "| Action | Frames | Near-white edge hint | Detached near-white | Yellow hint | Border contact | Tiny-component hints | Contact sheet | Animation |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |",
    ]
    output_map = {item["actionId"]: item for item in outputs}
    for result in results:
        output = output_map[result["actionId"]]
        lines.append(
            f"| `{result['actionId']}` | {result['frameCount']} | "
            f"{result['edgeColorHints']['whiteMatteRatio']:.1%} | "
            f"{result['edgeColorHints']['detachedWhiteMattePixels']} | "
            f"{result['edgeColorHints']['yellowMatteRatio']:.1%} | "
            f"{len(result['borderContactFrames'])} | {len(result['tinyComponentFrames'])} | "
            f"[{Path(output['contactSheet']).name}](contact-sheets/{Path(output['contactSheet']).name}) | "
            f"[{Path(output['animation']).name}](animations/{Path(output['animation']).name}) |"
        )
    lines.extend(
        [
            "",
            "## Review Rules",
            "",
            "- Review white, dark, checkerboard and teal composites for halos and chroma residue.",
            "- Near-white edge hints include legitimate anti-aliased white fur and are not a residual rate.",
            "- Detached near-white pixels are contextual review hints outside a five-pixel opaque-white neighborhood.",
            "- Treat pixel metrics as hints. Approved shadows and detached symbols are not defects.",
            "- Verify outline continuity and style at the actual desktop display size.",
            "- Review edge_peek in both original and mirrored playback.",
        ]
    )
    (OUTPUT_ROOT / "REPORT.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> None:
    manifest = load_manifest()
    actions = action_map(manifest)
    missing = [action_id for action_id in ACTION_ORDER if action_id not in actions]
    if missing:
        raise RuntimeError(f"Missing actions: {', '.join(missing)}")

    for generated_directory in (SHEET_ROOT, ANIMATION_ROOT):
        if generated_directory.exists():
            shutil.rmtree(generated_directory)
    for generated_file in (OUTPUT_ROOT / "metrics.json", OUTPUT_ROOT / "REPORT.md"):
        if generated_file.exists():
            generated_file.unlink()
    SHEET_ROOT.mkdir(parents=True)
    ANIMATION_ROOT.mkdir(parents=True)

    results: list[dict[str, Any]] = []
    outputs: list[dict[str, str]] = []
    for action_id in ACTION_ORDER:
        action = actions[action_id]
        frames = load_frames(action)
        effects = load_walk_effects(action) if action_id == "walk" else None
        contact_sheet = build_contact_sheet(action_id, frames, effects)
        animation = save_animation(action_id, frames, action["fps"], effects)
        output: dict[str, str] = {
            "actionId": action_id,
            "contactSheet": str(contact_sheet),
            "animation": str(animation),
        }
        if action_id == "edge_peek":
            output["mirroredAnimation"] = str(
                save_animation(action_id, frames, action["fps"], effects, mirror=True)
            )
        outputs.append(output)
        results.append(action_metrics(action_id, frames))
        print(f"Audited {action_id}: {len(frames)} frames")

    payload = {
        "status": "review-only-no-runtime-assets-modified",
        "sourceManifest": str(MANIFEST_PATH.relative_to(PROJECT_ROOT)),
        "backgrounds": [name for name, _ in BACKGROUND_SPECS],
        "actions": results,
        "outputs": outputs,
    }
    (OUTPUT_ROOT / "metrics.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    write_markdown_report(results, outputs)
    print(f"Wrote visual QA artifacts to {OUTPUT_ROOT}")


if __name__ == "__main__":
    main()
