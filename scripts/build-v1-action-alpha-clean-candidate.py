#!/usr/bin/env python3
"""Build a non-destructive V1 PNG edge and baked-ground cleanup candidate.

Edge cleanup preserves source alpha and extends trusted interior RGB through
the outer matte band. Optional ground repair reconstructs only the selected
bottom-strip alpha. Runtime V1 assets are never modified by this script.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from collections import deque
from pathlib import Path
from typing import Iterable

from PIL import Image, ImageDraw, ImageFilter, ImageFont


PROJECT_ROOT = Path(__file__).resolve().parents[1]
V1_ROOT = PROJECT_ROOT / "apps/desktop/renderer/assets/characters/giant_panda/v1"
MANIFEST_PATH = V1_ROOT / "action_manifest.json"
DEFAULT_OUTPUT_ROOT = PROJECT_ROOT / "diagnostics/v1-action-qa/candidates"
FONT_PATH = Path("/System/Library/Fonts/Hiragino Sans GB.ttc")
BACKGROUNDS = (
    ("white", (246, 247, 245, 255)),
    ("dark", (30, 34, 39, 255)),
    ("checker", None),
    ("teal", (16, 126, 132, 255)),
)
NEIGHBORS = (
    (-1, -1),
    (0, -1),
    (1, -1),
    (-1, 0),
    (1, 0),
    (-1, 1),
    (0, 1),
    (1, 1),
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--action", default="roll", help="V1 action id to process")
    parser.add_argument(
        "--edge-depth",
        type=int,
        default=2,
        help="Opaque silhouette depth, in native pixels, whose RGB may be cleaned",
    )
    parser.add_argument(
        "--edge-depth-override",
        action="append",
        default=[],
        metavar="FRAME_OR_RANGE:DEPTH",
        help="Per-frame depth such as 21-23:4; may be supplied more than once",
    )
    parser.add_argument(
        "--ground-matte-repair",
        action="append",
        default=[],
        metavar="FRAME_OR_RANGE",
        help="Dematte a baked pale ground shadow in selected frames, such as 21-23",
    )
    parser.add_argument(
        "--ground-matte-blur",
        type=float,
        default=0,
        help="Optional blur radius for the reconstructed ground-shadow alpha",
    )
    parser.add_argument(
        "--ground-matte-blur-override",
        action="append",
        default=[],
        metavar="FRAME_OR_RANGE:RADIUS",
        help="Per-frame ground blur such as 0:0 or 57-59:0; may be supplied more than once",
    )
    parser.add_argument(
        "--neutralize-isolated-low-alpha",
        action="store_true",
        help="Neutralize RGB color spill in unreached pixels with alpha <= 16",
    )
    parser.add_argument(
        "--output",
        type=Path,
        help="Output directory; defaults to diagnostics/v1-action-qa/candidates/<action>-alpha-clean",
    )
    return parser.parse_args()


def load_font(size: int) -> ImageFont.ImageFont:
    if FONT_PATH.exists():
        return ImageFont.truetype(str(FONT_PATH), size, index=0)
    return ImageFont.load_default()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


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
        raise ValueError(f"Missing background color for {name}")
    return Image.new("RGBA", size, color)


def compose(sprite: Image.Image, name: str, color: tuple[int, int, int, int] | None, size: int) -> Image.Image:
    canvas = background(name, color, sprite.size)
    canvas.alpha_composite(sprite)
    return canvas.convert("RGB").resize((size, size), Image.Resampling.LANCZOS)


def distance_from_transparency(alpha: list[int], width: int, height: int) -> list[int]:
    """Return the 8-neighbor distance of foreground pixels from transparent space."""
    maximum = width + height
    distance = [maximum] * (width * height)
    queue: deque[int] = deque()

    for index, value in enumerate(alpha):
        if value == 0:
            distance[index] = 0
            queue.append(index)

    while queue:
        index = queue.popleft()
        x = index % width
        y = index // width
        next_distance = distance[index] + 1
        for dx, dy in NEIGHBORS:
            nx = x + dx
            ny = y + dy
            if nx < 0 or nx >= width or ny < 0 or ny >= height:
                continue
            neighbor = ny * width + nx
            if next_distance < distance[neighbor]:
                distance[neighbor] = next_distance
                queue.append(neighbor)
    return distance


def clean_edge_rgb(
    source: Image.Image,
    edge_depth: int,
    *,
    neutralize_isolated_low_alpha: bool = False,
) -> tuple[Image.Image, dict[str, int]]:
    """Replace matte RGB in the edge band while preserving the exact alpha plane."""
    if source.mode != "RGBA" or source.size != (256, 256):
        raise ValueError(f"Expected a 256x256 RGBA source, got {source.mode} {source.size}")

    width, height = source.size
    pixels = list(source.getdata())
    alpha = [pixel[3] for pixel in pixels]
    distance = distance_from_transparency(alpha, width, height)

    # Semi-transparent pixels can carry a white/chroma matte. The outer opaque
    # contour may carry the same spill, so include a narrow native-pixel band.
    target = [
        value > 0 and (value < 255 or distance[index] <= edge_depth)
        for index, value in enumerate(alpha)
    ]
    trusted = [
        value == 255 and distance[index] > edge_depth
        for index, value in enumerate(alpha)
    ]

    colors: list[tuple[int, int, int] | None] = [None] * len(pixels)
    frontier: deque[int] = deque()
    for index, is_trusted in enumerate(trusted):
        if not is_trusted:
            continue
        colors[index] = pixels[index][:3]
        x = index % width
        y = index // width
        if any(
            0 <= x + dx < width
            and 0 <= y + dy < height
            and target[(y + dy) * width + (x + dx)]
            for dx, dy in NEIGHBORS
        ):
            frontier.append(index)

    queued = bytearray(len(pixels))
    for index in frontier:
        queued[index] = 1

    # Expand trusted interior color through the target band. Averaging all
    # already-known neighbors avoids directional streaks at rounded contours.
    changed = 0
    reached = 0
    while frontier:
        layer_candidates: set[int] = set()
        layer_count = len(frontier)
        for _ in range(layer_count):
            index = frontier.popleft()
            x = index % width
            y = index // width
            for dx, dy in NEIGHBORS:
                nx = x + dx
                ny = y + dy
                if nx < 0 or nx >= width or ny < 0 or ny >= height:
                    continue
                neighbor = ny * width + nx
                if target[neighbor] and colors[neighbor] is None:
                    layer_candidates.add(neighbor)

        for index in layer_candidates:
            x = index % width
            y = index // width
            neighbor_colors: list[tuple[int, int, int]] = []
            for dx, dy in NEIGHBORS:
                nx = x + dx
                ny = y + dy
                if nx < 0 or nx >= width or ny < 0 or ny >= height:
                    continue
                color = colors[ny * width + nx]
                if color is not None:
                    neighbor_colors.append(color)
            if not neighbor_colors:
                continue
            replacement = tuple(
                round(sum(color[channel] for color in neighbor_colors) / len(neighbor_colors))
                for channel in range(3)
            )
            colors[index] = replacement
            reached += 1
            if replacement != pixels[index][:3]:
                changed += 1
            if not queued[index]:
                frontier.append(index)
                queued[index] = 1

    output_pixels = []
    neutralized_isolated_pixels = 0
    for index, pixel in enumerate(pixels):
        replacement = colors[index] if target[index] and colors[index] is not None else pixel[:3]
        if (
            neutralize_isolated_low_alpha
            and target[index]
            and colors[index] is None
            and 0 < pixel[3] <= 16
        ):
            luminance = round(0.2126 * pixel[0] + 0.7152 * pixel[1] + 0.0722 * pixel[2])
            replacement = (luminance, luminance, luminance)
            was_neutralized = replacement != pixel[:3]
            neutralized_isolated_pixels += int(was_neutralized)
            changed += int(was_neutralized)
        output_pixels.append((*replacement, pixel[3]))

    output = Image.new("RGBA", source.size)
    output.putdata(output_pixels)
    if output.getchannel("A").tobytes() != source.getchannel("A").tobytes():
        raise AssertionError("Alpha plane changed during edge cleanup")

    return output, {
        "targetPixels": sum(target),
        "reachedPixels": reached,
        "changedRgbPixels": changed,
        "unchangedIsolatedPixels": sum(
            1 for index, is_target in enumerate(target) if is_target and colors[index] is None
        ),
        "neutralizedIsolatedLowAlphaPixels": neutralized_isolated_pixels,
        "changedAlphaPixels": 0,
    }


def frame_paths(action: dict[str, object]) -> list[Path]:
    asset = action["asset"]
    if not isinstance(asset, dict):
        raise ValueError("Invalid action asset")
    pattern = str(asset["path"])
    folder = V1_ROOT / Path(pattern).parent
    return [folder / f"frame_{index:03d}.png" for index in range(int(asset["frames"]))]


def frame_depths(frame_count: int, default: int, overrides: list[str]) -> list[int]:
    depths = [default] * frame_count
    for override in overrides:
        try:
            frame_spec, depth_spec = override.split(":", 1)
            depth = int(depth_spec)
            if "-" in frame_spec:
                start_spec, end_spec = frame_spec.split("-", 1)
                start = int(start_spec)
                end = int(end_spec)
            else:
                start = end = int(frame_spec)
        except ValueError as exc:
            raise ValueError(f"Invalid --edge-depth-override: {override}") from exc
        if depth < 0 or depth > 8 or start < 0 or end < start or end >= frame_count:
            raise ValueError(f"Out-of-range --edge-depth-override: {override}")
        for frame_index in range(start, end + 1):
            depths[frame_index] = depth
    return depths


def frame_blurs(frame_count: int, default: float, overrides: list[str]) -> list[float]:
    radii = [default] * frame_count
    for override in overrides:
        try:
            frame_spec, radius_spec = override.split(":", 1)
            radius = float(radius_spec)
            if "-" in frame_spec:
                start_spec, end_spec = frame_spec.split("-", 1)
                start = int(start_spec)
                end = int(end_spec)
            else:
                start = end = int(frame_spec)
        except ValueError as exc:
            raise ValueError(f"Invalid --ground-matte-blur-override: {override}") from exc
        if radius < 0 or radius > 8 or start < 0 or end < start or end >= frame_count:
            raise ValueError(f"Out-of-range --ground-matte-blur-override: {override}")
        for frame_index in range(start, end + 1):
            radii[frame_index] = radius
    return radii


def selected_frames(frame_count: int, selections: list[str]) -> set[int]:
    selected: set[int] = set()
    for selection in selections:
        try:
            if "-" in selection:
                start_spec, end_spec = selection.split("-", 1)
                start = int(start_spec)
                end = int(end_spec)
            else:
                start = end = int(selection)
        except ValueError as exc:
            raise ValueError(f"Invalid frame selection: {selection}") from exc
        if start < 0 or end < start or end >= frame_count:
            raise ValueError(f"Out-of-range frame selection: {selection}")
        selected.update(range(start, end + 1))
    return selected


def repair_baked_ground_matte(
    source: Image.Image,
    candidate: Image.Image,
    *,
    start_y: int = 198,
    blur_radius: float = 0,
) -> tuple[Image.Image, dict[str, int]]:
    """Recover a soft dark shadow from a pale shadow baked over white.

    The operation is constrained to the bottom strip and neutral light pixels,
    so dark paws and the character silhouette remain untouched.
    """
    source_pixels = list(source.getdata())
    candidate_pixels = list(candidate.getdata())
    selected = bytearray(source.width * source.height)
    ground_like = bytearray(source.width * source.height)
    raw_shadow_alpha = bytearray(source.width * source.height)

    for index, source_pixel in enumerate(source_pixels):
        red, green, blue, alpha = source_pixel
        y = index // source.width
        luminance = round(0.2126 * red + 0.7152 * green + 0.0722 * blue)
        chroma = max(red, green, blue) - min(red, green, blue)
        if alpha > 0 and y >= start_y and luminance >= 100 and chroma <= 24:
            ground_like[index] = 1
        if alpha > 0 and y >= start_y and luminance >= 100 and chroma < 24:
            observed_luminance = round((alpha * luminance + (255 - alpha) * 255) / 255)
            selected[index] = 1
            raw_shadow_alpha[index] = max(0, min(72, round((255 - observed_luminance) * 0.72)))

    shadow_alpha_image = Image.frombytes("L", source.size, bytes(raw_shadow_alpha))
    if blur_radius > 0:
        shadow_alpha_image = shadow_alpha_image.filter(ImageFilter.GaussianBlur(radius=blur_radius))
    repaired_alpha = shadow_alpha_image.tobytes()

    output_pixels: list[tuple[int, int, int, int]] = []
    changed_alpha = 0
    changed_rgb = 0
    repaired = 0

    for index, (source_pixel, candidate_pixel) in enumerate(zip(source_pixels, candidate_pixels)):
        if selected[index]:
            replacement = (30, 28, 27, repaired_alpha[index])
            repaired += 1
            changed_rgb += replacement[:3] != candidate_pixel[:3]
            changed_alpha += replacement[3] != candidate_pixel[3]
            output_pixels.append(replacement)
        else:
            output_pixels.append(candidate_pixel)

    # A blurred shadow can leave one- or two-pixel threshold islands where the
    # baked source was noisy. Remove only tiny components made entirely from
    # repaired ground pixels; character pixels are never eligible.
    alpha_values = [pixel[3] for pixel in output_pixels]
    visited = bytearray(len(output_pixels))
    removed_tiny_pixels = 0
    for start, alpha_value in enumerate(alpha_values):
        if visited[start] or alpha_value < 48:
            continue
        component: list[int] = []
        queue: deque[int] = deque((start,))
        visited[start] = 1
        while queue:
            pixel_index = queue.popleft()
            component.append(pixel_index)
            x = pixel_index % source.width
            y = pixel_index // source.width
            for dx, dy in NEIGHBORS:
                nx = x + dx
                ny = y + dy
                if nx < 0 or nx >= source.width or ny < 0 or ny >= source.height:
                    continue
                neighbor = ny * source.width + nx
                if not visited[neighbor] and alpha_values[neighbor] >= 48:
                    visited[neighbor] = 1
                    queue.append(neighbor)
        if len(component) <= 4 and all(ground_like[pixel_index] for pixel_index in component):
            for pixel_index in component:
                red, green, blue, _ = output_pixels[pixel_index]
                output_pixels[pixel_index] = (red, green, blue, 0)
            removed_tiny_pixels += len(component)

    # Remove detached, nearly invisible white floor specks without touching
    # anti-aliased white fur, which remains connected to the main silhouette.
    alpha_values = [pixel[3] for pixel in output_pixels]
    visited = bytearray(len(output_pixels))
    removed_low_alpha_white_pixels = 0
    for start, alpha_value in enumerate(alpha_values):
        if visited[start] or alpha_value < 8:
            continue
        component: list[int] = []
        queue = deque((start,))
        visited[start] = 1
        while queue:
            pixel_index = queue.popleft()
            component.append(pixel_index)
            x = pixel_index % source.width
            y = pixel_index // source.width
            for dx, dy in NEIGHBORS:
                nx = x + dx
                ny = y + dy
                if nx < 0 or nx >= source.width or ny < 0 or ny >= source.height:
                    continue
                neighbor = ny * source.width + nx
                if not visited[neighbor] and alpha_values[neighbor] >= 8:
                    visited[neighbor] = 1
                    queue.append(neighbor)
        if len(component) > 4:
            continue
        is_low_alpha_white_floor = all(
            pixel_index // source.width >= start_y
            and output_pixels[pixel_index][3] <= 16
            and min(output_pixels[pixel_index][:3]) > 225
            and max(output_pixels[pixel_index][:3]) - min(output_pixels[pixel_index][:3]) < 18
            for pixel_index in component
        )
        if is_low_alpha_white_floor:
            for pixel_index in component:
                red, green, blue, _ = output_pixels[pixel_index]
                output_pixels[pixel_index] = (red, green, blue, 0)
            removed_low_alpha_white_pixels += len(component)

    output = Image.new("RGBA", candidate.size)
    output.putdata(output_pixels)
    return output, {
        "groundMattePixels": repaired,
        "groundMatteChangedRgbPixels": changed_rgb,
        "groundMatteChangedAlphaPixels": changed_alpha,
        "groundMatteRemovedTinyPixels": removed_tiny_pixels,
        "groundMatteRemovedLowAlphaWhitePixels": removed_low_alpha_white_pixels,
    }


def build_keyframe_sheet(
    action_id: str,
    originals: list[Image.Image],
    candidates: list[Image.Image],
    output_path: Path,
) -> None:
    selected = sorted(set(round(index) for index in [
        0,
        (len(originals) - 1) * 0.14,
        (len(originals) - 1) * 0.29,
        (len(originals) - 1) * 0.43,
        (len(originals) - 1) * 0.57,
        (len(originals) - 1) * 0.71,
        (len(originals) - 1) * 0.86,
        len(originals) - 1,
    ]))
    tile = 128
    label_height = 24
    header_height = 56
    columns = len(selected)
    rows = len(BACKGROUNDS) * 2
    sheet = Image.new("RGB", (columns * tile, header_height + rows * (tile + label_height)), (26, 29, 33))
    draw = ImageDraw.Draw(sheet)
    draw.text(
        (16, 14),
        f"{action_id} | V1 original vs alpha-clean candidate | actual CSS size: 128px",
        font=load_font(21),
        fill=(245, 246, 247),
    )
    label_font = load_font(12)
    for background_index, (name, color) in enumerate(BACKGROUNDS):
        for version_index, (version, frames) in enumerate((("V1", originals), ("candidate", candidates))):
            row = background_index * 2 + version_index
            y = header_height + row * (tile + label_height)
            for column, frame_index in enumerate(selected):
                x = column * tile
                sheet.paste(compose(frames[frame_index], name, color, tile), (x, y))
                label = f"{frame_index:02d} {name} {version}"
                label_color = (240, 242, 243) if name == "dark" else (35, 40, 44)
                stroke = (26, 29, 33) if name == "dark" else (246, 247, 245)
                draw.text(
                    (x + 4, y + tile - 17),
                    label,
                    font=label_font,
                    fill=label_color,
                    stroke_width=2,
                    stroke_fill=stroke,
                )
    sheet.save(output_path, optimize=True)


def animation_frame(original: Image.Image, candidate: Image.Image) -> Image.Image:
    panel = 128
    header = 34
    canvas = Image.new("RGB", (panel * 4, header + panel * 2), (24, 27, 31))
    draw = ImageDraw.Draw(canvas)
    font = load_font(14)
    draw.text((12, 8), "V1 original", font=font, fill=(244, 245, 246))
    draw.text((panel * 2 + 12, 8), "alpha-clean candidate", font=font, fill=(244, 245, 246))
    preview_backgrounds = BACKGROUNDS[:2]
    for version_index, sprite in enumerate((original, candidate)):
        x_offset = version_index * panel * 2
        for background_index, (name, color) in enumerate(preview_backgrounds):
            x = x_offset + background_index * panel
            canvas.paste(compose(sprite, name, color, panel), (x, header))
        for background_index, (name, color) in enumerate(BACKGROUNDS[2:]):
            x = x_offset + background_index * panel
            canvas.paste(compose(sprite, name, color, panel), (x, header + panel))
    return canvas


def save_comparison_animation(
    originals: Iterable[Image.Image],
    candidates: Iterable[Image.Image],
    output_path: Path,
    fps: int,
) -> None:
    frames = [animation_frame(original, candidate) for original, candidate in zip(originals, candidates)]
    frames[0].save(
        output_path,
        save_all=True,
        append_images=frames[1:],
        duration=max(20, round(1000 / max(1, fps))),
        loop=0,
        disposal=2,
        optimize=False,
    )


def effect_frame_paths(action: dict[str, object]) -> list[list[Path]]:
    frame_count = int(action["asset"]["frames"])
    paths_by_effect: list[list[Path]] = []
    for effect in action.get("effects", []):
        if not isinstance(effect, dict) or effect.get("layer") != "under-pet":
            continue
        asset = effect.get("asset")
        if not isinstance(asset, dict) or asset.get("type") != "png-sequence":
            continue
        if int(asset.get("frames", 0)) != frame_count:
            raise ValueError(f"Effect frame count does not match action: {effect.get('effectId')}")
        pattern = str(asset["path"])
        folder = V1_ROOT / Path(pattern).parent
        paths_by_effect.append([
            folder / f"frame_{index:03d}.png"
            for index in range(frame_count)
        ])
    return paths_by_effect


def render_motion_panel(
    sprite: Image.Image,
    effects: list[Image.Image],
    *,
    background_color: tuple[int, int, int, int],
    progress: float,
    distance: int,
) -> Image.Image:
    panel_size = (260, 146)
    sprite_size = 128
    canvas = Image.new("RGBA", panel_size, background_color)
    x = 20 + round(max(0, min(1, progress)) * distance)
    y = panel_size[1] - sprite_size - 6
    for effect in effects:
        resized = effect.resize((sprite_size, sprite_size), Image.Resampling.LANCZOS)
        canvas.alpha_composite(resized, (x, y))
    resized_sprite = sprite.resize((sprite_size, sprite_size), Image.Resampling.LANCZOS)
    canvas.alpha_composite(resized_sprite, (x, y))
    return canvas.convert("RGB")


def save_motion_comparison_animation(
    action: dict[str, object],
    originals: list[Image.Image],
    candidates: list[Image.Image],
    effects_by_frame: list[list[Image.Image]],
    output_path: Path,
) -> None:
    motion = action.get("motion")
    if not isinstance(motion, dict) or motion.get("type") != "translate":
        return
    progress_values = motion.get("gaitProgressByFrame")
    if not isinstance(progress_values, list) or len(progress_values) != len(originals):
        raise ValueError("Missing or mismatched gaitProgressByFrame")
    distance_range = motion.get("distanceCssPxRange")
    if not isinstance(distance_range, list) or not distance_range:
        raise ValueError("Missing distanceCssPxRange")
    distance = round(float(distance_range[-1]))

    header_height = 38
    panel_width = 260
    panel_height = 146
    frames: list[Image.Image] = []
    backgrounds = ((30, 34, 39, 255), (16, 126, 132, 255))
    for frame_index, (original, candidate) in enumerate(zip(originals, candidates)):
        canvas = Image.new(
            "RGB",
            (panel_width * len(backgrounds), header_height + panel_height * 2),
            (24, 27, 31),
        )
        draw = ImageDraw.Draw(canvas)
        draw.text(
            (12, 9),
            f"walk runtime motion | {distance}px | frame {frame_index:02d}",
            font=load_font(15),
            fill=(244, 245, 246),
        )
        for row, (label, sprite) in enumerate((("V1", original), ("candidate", candidate))):
            for column, color in enumerate(backgrounds):
                panel = render_motion_panel(
                    sprite,
                    effects_by_frame[frame_index],
                    background_color=color,
                    progress=float(progress_values[frame_index]),
                    distance=distance,
                )
                x = column * panel_width
                y = header_height + row * panel_height
                canvas.paste(panel, (x, y))
                draw.text(
                    (x + 7, y + 6),
                    label,
                    font=load_font(13),
                    fill=(244, 245, 246),
                    stroke_width=2,
                    stroke_fill=color[:3],
                )
        frames.append(canvas)
    frames[0].save(
        output_path,
        save_all=True,
        append_images=frames[1:],
        duration=max(20, round(1000 / max(1, int(action["fps"])))),
        loop=0,
        disposal=2,
        optimize=False,
    )


def render_edge_runtime_panel(
    sprite: Image.Image,
    *,
    edge: str,
    background_color: tuple[int, int, int, int],
    visible_window_css_px: int,
) -> Image.Image:
    window_size = 180
    sprite_size = 128
    render_position = (26, 26)
    offscreen_width = window_size - visible_window_css_px
    window = Image.new("RGBA", (window_size, window_size), (0, 0, 0, 0))
    rendered_sprite = sprite.resize((sprite_size, sprite_size), Image.Resampling.LANCZOS)
    if edge == "right":
        rendered_sprite = rendered_sprite.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    window.alpha_composite(rendered_sprite, render_position)
    if edge == "left":
        visible_window = window.crop((offscreen_width, 0, window_size, window_size))
    else:
        visible_window = window.crop((0, 0, visible_window_css_px, window_size))

    panel_width = 220
    panel = Image.new("RGBA", (panel_width, window_size), background_color)
    x = 0 if edge == "left" else panel_width - visible_window_css_px
    panel.alpha_composite(visible_window, (x, 0))
    return panel.convert("RGB")


def save_edge_runtime_comparison_animation(
    action: dict[str, object],
    originals: list[Image.Image],
    candidates: list[Image.Image],
    output_path: Path,
) -> None:
    attachment = action.get("edgeAttachment")
    if not isinstance(attachment, dict) or not attachment.get("anchorToScreenEdge"):
        return
    visible_window_css_px = int(attachment.get("visibleWindowCssPx", 116))
    header_height = 40
    panel_width = 220
    panel_height = 180
    columns = (
        ("V1 left", "left", originals),
        ("candidate left", "left", candidates),
        ("V1 right", "right", originals),
        ("candidate right", "right", candidates),
    )
    backgrounds = ((30, 34, 39, 255), (16, 126, 132, 255))
    frames: list[Image.Image] = []
    for frame_index in range(len(originals)):
        canvas = Image.new(
            "RGB",
            (panel_width * len(columns), header_height + panel_height * len(backgrounds)),
            (24, 27, 31),
        )
        draw = ImageDraw.Draw(canvas)
        draw.text(
            (12, 9),
            f"edge_peek runtime crop | visible {visible_window_css_px}px | frame {frame_index:02d}",
            font=load_font(15),
            fill=(244, 245, 246),
        )
        for row, color in enumerate(backgrounds):
            for column, (label, edge, sequence) in enumerate(columns):
                panel = render_edge_runtime_panel(
                    sequence[frame_index],
                    edge=edge,
                    background_color=color,
                    visible_window_css_px=visible_window_css_px,
                )
                x = column * panel_width
                y = header_height + row * panel_height
                canvas.paste(panel, (x, y))
                draw.text(
                    (x + 7, y + 7),
                    label,
                    font=load_font(13),
                    fill=(244, 245, 246),
                    stroke_width=2,
                    stroke_fill=color[:3],
                )
        frames.append(canvas)
    frames[0].save(
        output_path,
        save_all=True,
        append_images=frames[1:],
        duration=max(20, round(1000 / max(1, int(action["fps"])))),
        loop=0,
        disposal=2,
        optimize=False,
    )


def write_edge_browser_preview(
    action: dict[str, object],
    candidate_root: Path,
    output_path: Path,
) -> None:
    attachment = action.get("edgeAttachment")
    if not isinstance(attachment, dict) or not attachment.get("anchorToScreenEdge"):
        return
    visible_window_css_px = int(attachment.get("visibleWindowCssPx", 116))
    offscreen_width = 180 - visible_window_css_px
    frame_count = int(action["asset"]["frames"])
    preferred = [2, 4, 6, 8, 10, 12, 13, 15, 18, 20, 22]
    selected = [frame for frame in preferred if frame < frame_count]
    cards: list[str] = []
    for frame_index in selected:
        image_uri = (candidate_root / f"frame_{frame_index:03d}.png").resolve().as_uri()
        samples = "".join(
            f'<div class="screen {background_name} {edge}"><div class="pet-window">'
            f'<img src="{image_uri}" alt=""></div></div>'
            for background_name in ("dark", "teal")
            for edge in ("left", "right")
        )
        cards.append(
            f'<section class="card"><div class="title">candidate frame {frame_index:02d}</div>'
            f'<div class="samples">{samples}</div></section>'
        )
    document = f"""<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8">
    <title>edge_peek runtime browser preview</title>
    <style>
      * {{ box-sizing: border-box; }}
      body {{ margin: 0; padding: 20px; background: #111418; color: #f5f6f7; font-family: -apple-system, BlinkMacSystemFont, sans-serif; }}
      h1 {{ margin: 0 0 16px; font-size: 22px; letter-spacing: 0; }}
      main {{ display: grid; grid-template-columns: repeat(2, max-content); gap: 14px; }}
      .card {{ padding: 10px; border: 1px solid #343a40; background: #1e2227; }}
      .title {{ margin-bottom: 8px; font-size: 13px; color: #d8dde2; }}
      .samples {{ display: grid; grid-template-columns: repeat(2, 220px); gap: 8px; }}
      .screen {{ position: relative; width: 220px; height: 180px; overflow: hidden; }}
      .screen.dark {{ background: #1e2227; }}
      .screen.teal {{ background: #107e84; }}
      .pet-window {{ position: absolute; top: 0; width: 180px; height: 180px; }}
      .left .pet-window {{ left: -{offscreen_width}px; }}
      .right .pet-window {{ right: -{offscreen_width}px; }}
      img {{ position: absolute; left: 26px; top: 26px; width: 128px; height: 128px; object-fit: contain; }}
      .right img {{ transform: scaleX(-1); }}
    </style>
  </head>
  <body>
    <h1>edge_peek / actual browser geometry: 180px window, 128px sprite, {visible_window_css_px}px visible</h1>
    <main>{''.join(cards)}</main>
  </body>
</html>
"""
    output_path.write_text(document, encoding="utf-8")


def write_browser_preview(
    action_id: str,
    source_paths: list[Path],
    candidate_root: Path,
    output_path: Path,
) -> None:
    cards: list[str] = []
    if len(source_paths) <= 8:
        selected = list(range(len(source_paths)))
    else:
        selected = sorted({round(index * (len(source_paths) - 1) / 7) for index in range(8)})
    for index in selected:
        source_path = source_paths[index]
        candidate_path = candidate_root / f"frame_{index:03d}.png"
        for label, image_path in (("V1", source_path), ("candidate", candidate_path)):
            samples = "".join(
                f'<div class="sample {background_name}"><img src="{image_path.resolve().as_uri()}" alt=""></div>'
                for background_name in ("dark", "checker", "teal")
            )
            cards.append(
                f'<section class="card"><div class="title">frame {index:02d} / {label}</div>'
                f'<div class="samples">{samples}</div></section>'
            )

    document = f"""<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8">
    <title>{action_id} alpha-clean browser preview</title>
    <style>
      * {{ box-sizing: border-box; }}
      body {{ margin: 0; padding: 20px; background: #111418; color: #f5f6f7; font-family: -apple-system, BlinkMacSystemFont, sans-serif; }}
      h1 {{ margin: 0 0 16px; font-size: 22px; letter-spacing: 0; }}
      main {{ display: grid; grid-template-columns: repeat(2, max-content); gap: 14px; }}
      .card {{ padding: 10px; border: 1px solid #343a40; background: #1e2227; }}
      .title {{ margin-bottom: 8px; font-size: 13px; color: #d8dde2; }}
      .samples {{ display: grid; grid-template-columns: repeat(3, 128px); gap: 8px; }}
      .sample {{ width: 128px; height: 128px; overflow: hidden; }}
      .dark {{ background: #1e2227; }}
      .teal {{ background: #107e84; }}
      .checker {{
        background-color: #eef0f1;
        background-image: linear-gradient(45deg, #d3d6d8 25%, transparent 25%), linear-gradient(-45deg, #d3d6d8 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #d3d6d8 75%), linear-gradient(-45deg, transparent 75%, #d3d6d8 75%);
        background-position: 0 0, 0 6px, 6px -6px, -6px 0;
        background-size: 12px 12px;
      }}
      img {{ display: block; width: 128px; height: 128px; object-fit: contain; }}
    </style>
  </head>
  <body>
    <h1>{action_id} / browser CSS rendering at 128px</h1>
    <main>{''.join(cards)}</main>
  </body>
</html>
"""
    output_path.write_text(document, encoding="utf-8")


def main() -> None:
    args = parse_args()
    if args.edge_depth < 0 or args.edge_depth > 8:
        raise ValueError("--edge-depth must be between 0 and 8")
    if args.ground_matte_blur < 0 or args.ground_matte_blur > 8:
        raise ValueError("--ground-matte-blur must be between 0 and 8")

    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    actions = {action["actionId"]: action for action in manifest["actions"]}
    if args.action not in actions:
        raise KeyError(f"Unknown V1 action: {args.action}")
    action = actions[args.action]
    paths = frame_paths(action)
    cleanup_depths = frame_depths(len(paths), args.edge_depth, args.edge_depth_override)
    cleanup_blurs = frame_blurs(
        len(paths),
        args.ground_matte_blur,
        args.ground_matte_blur_override,
    )
    ground_matte_frames = selected_frames(len(paths), args.ground_matte_repair)
    output_root = (args.output or DEFAULT_OUTPUT_ROOT / f"{args.action}-alpha-clean").resolve()
    frame_root = output_root / "frames"
    output_root.mkdir(parents=True, exist_ok=True)
    frame_root.mkdir(parents=True, exist_ok=True)

    originals: list[Image.Image] = []
    candidates: list[Image.Image] = []
    frame_results: list[dict[str, object]] = []
    for index, source_path in enumerate(paths):
        with Image.open(source_path) as image:
            source = image.copy()
        candidate, metrics = clean_edge_rgb(
            source,
            cleanup_depths[index],
            neutralize_isolated_low_alpha=args.neutralize_isolated_low_alpha,
        )
        matte_metrics = {
            "groundMattePixels": 0,
            "groundMatteChangedRgbPixels": 0,
            "groundMatteChangedAlphaPixels": 0,
            "groundMatteRemovedTinyPixels": 0,
            "groundMatteRemovedLowAlphaWhitePixels": 0,
        }
        if index in ground_matte_frames:
            candidate, matte_metrics = repair_baked_ground_matte(
                source,
                candidate,
                blur_radius=cleanup_blurs[index],
            )
            metrics["changedAlphaPixels"] = matte_metrics["groundMatteChangedAlphaPixels"]
            metrics["changedRgbPixels"] += matte_metrics["groundMatteChangedRgbPixels"]
        candidate_path = frame_root / f"frame_{index:03d}.png"
        candidate.save(candidate_path, optimize=True)
        originals.append(source)
        candidates.append(candidate)
        frame_results.append({
            "frame": index,
            "source": str(source_path.relative_to(PROJECT_ROOT)),
            "sourceSha256": sha256_bytes(source_path.read_bytes()),
            "candidateSha256": sha256_bytes(candidate_path.read_bytes()),
            "sourceAlphaSha256": sha256_bytes(source.getchannel("A").tobytes()),
            "candidateAlphaSha256": sha256_bytes(candidate.getchannel("A").tobytes()),
            "edgeDepthPx": cleanup_depths[index],
            "groundMatteBlurRadius": cleanup_blurs[index],
            **metrics,
            **matte_metrics,
        })

    build_keyframe_sheet(
        args.action,
        originals,
        candidates,
        output_root / "original-vs-candidate-keyframes.png",
    )
    save_comparison_animation(
        originals,
        candidates,
        output_root / "original-vs-candidate.gif",
        int(action["fps"]),
    )
    effect_paths = effect_frame_paths(action)
    effects_by_frame: list[list[Image.Image]] = [[] for _ in paths]
    for paths_for_effect in effect_paths:
        for frame_index, effect_path in enumerate(paths_for_effect):
            with Image.open(effect_path) as image:
                effects_by_frame[frame_index].append(image.convert("RGBA"))
    if effect_paths or action.get("motion"):
        save_motion_comparison_animation(
            action,
            originals,
            candidates,
            effects_by_frame,
            output_root / "runtime-motion-with-fx-original-vs-candidate.gif",
        )
    if action.get("edgeAttachment"):
        save_edge_runtime_comparison_animation(
            action,
            originals,
            candidates,
            output_root / "runtime-edge-original-vs-candidate.gif",
        )
        write_edge_browser_preview(
            action,
            frame_root,
            output_root / "edge-runtime-browser-preview.html",
        )
    write_browser_preview(
        args.action,
        paths,
        frame_root,
        output_root / "browser-preview.html",
    )

    result = {
        "actionId": args.action,
        "sourceVersion": "giant_panda/v1 (read-only)",
        "candidateType": (
            "full PNG sequence; RGB matte cleanup plus targeted baked-ground dematte"
            if ground_matte_frames
            else "full PNG sequence; RGB matte cleanup only"
        ),
        "edgeDepthPx": args.edge_depth,
        "edgeDepthOverrides": args.edge_depth_override,
        "neutralizeIsolatedLowAlpha": args.neutralize_isolated_low_alpha,
        "groundMatteRepairFrames": sorted(ground_matte_frames),
        "groundMatteBlurRadius": args.ground_matte_blur,
        "groundMatteBlurOverrides": args.ground_matte_blur_override,
        "frameCount": len(candidates),
        "frameSize": [256, 256],
        "alphaInvariant": all(frame["changedAlphaPixels"] == 0 for frame in frame_results),
        "totalChangedRgbPixels": sum(int(frame["changedRgbPixels"]) for frame in frame_results),
        "totalChangedAlphaPixels": sum(int(frame["changedAlphaPixels"]) for frame in frame_results),
        "frames": frame_results,
    }
    (output_root / "RESULT.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Built {args.action} candidate: {output_root}")
    print(f"Frames: {len(candidates)}; alpha unchanged: {result['alphaInvariant']}")
    print(f"RGB pixels changed: {result['totalChangedRgbPixels']}")


if __name__ == "__main__":
    main()
