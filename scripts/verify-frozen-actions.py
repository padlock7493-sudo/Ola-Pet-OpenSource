#!/usr/bin/env python3
"""Lock and verify Ola Pet V1 action assets.

The lock covers the manifest, all ten action sequences, and action effects.
Normal verification is read-only. Use --write-lock only when intentionally
creating a newly approved asset version.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from datetime import date
from pathlib import Path
from typing import Any

from PIL import Image


PROJECT_ROOT = Path(__file__).resolve().parents[1]
ASSET_ROOT = PROJECT_ROOT / "apps/desktop/renderer/assets/characters/giant_panda/v1"
PACKAGE_ASSET_ROOT = (
    PROJECT_ROOT
    / "release/Ola Pet-darwin-arm64/Ola Pet.app/Contents/Resources/app"
    / "apps/desktop/renderer/assets/characters/giant_panda/v1"
)
LOCK_NAME = "asset-lock.json"
EXPECTED_MANIFEST_ID = "giant_panda.actions.v1"
EXPECTED_ACTION_IDS = (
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
ACTION_SOURCE_ROOT = PROJECT_ROOT / "art_sources/giant_panda"
SCRIPT_ROOT = PROJECT_ROOT / "scripts"
PNG_SEQUENCE_TYPE = "png-sequence"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def tracked_files(root: Path) -> dict[str, str]:
    return {
        path.relative_to(root).as_posix(): sha256(path)
        for path in sorted(root.rglob("*"))
        if path.is_file() and path.name not in {LOCK_NAME, ".DS_Store"}
    }


def load_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def is_blender_file(path: Path) -> bool:
    suffix = path.suffix.lower()
    return suffix == ".blend" or (
        suffix.startswith(".blend") and suffix.removeprefix(".blend").isdigit()
    )


def verify_png_only_pipeline() -> list[str]:
    """Reject Blender action sources and bpy-based generation scripts."""
    errors: list[str] = []
    for root in (ASSET_ROOT.parent, ACTION_SOURCE_ROOT, SCRIPT_ROOT):
        if not root.exists():
            continue
        for path in sorted(root.rglob("*")):
            if not path.is_file():
                continue
            if path.resolve() == Path(__file__).resolve():
                continue
            if is_blender_file(path):
                errors.append(
                    f"png-only pipeline: forbidden Blender file "
                    f"{path.relative_to(PROJECT_ROOT)}"
                )
            if path.suffix == ".py":
                source = path.read_text(encoding="utf-8", errors="ignore")
                if "import bpy" in source or "from bpy" in source:
                    errors.append(
                        f"png-only pipeline: forbidden bpy script "
                        f"{path.relative_to(PROJECT_ROOT)}"
                    )
    return errors


def write_lock() -> None:
    manifest = load_json(ASSET_ROOT / "action_manifest.json")
    lock = {
        "schemaVersion": 1,
        "assetVersion": manifest.get("assetVersion"),
        "manifestId": manifest.get("manifestId"),
        "lockedAt": date.today().isoformat(),
        "files": tracked_files(ASSET_ROOT),
    }
    (ASSET_ROOT / LOCK_NAME).write_text(
        json.dumps(lock, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Wrote {len(lock['files'])} V1 asset hashes to {ASSET_ROOT / LOCK_NAME}")


def verify_inventory(root: Path, label: str) -> list[str]:
    errors: list[str] = []
    manifest_path = root / "action_manifest.json"
    lock_path = root / LOCK_NAME

    if not manifest_path.exists():
        return [f"{label}: missing action_manifest.json"]
    if not lock_path.exists():
        return [f"{label}: missing {LOCK_NAME}"]

    manifest = load_json(manifest_path)
    lock = load_json(lock_path)
    actions = manifest.get("actions", [])
    action_ids = tuple(action.get("actionId") for action in actions)

    if manifest.get("manifestId") != EXPECTED_MANIFEST_ID:
        errors.append(
            f"{label}: expected manifestId {EXPECTED_MANIFEST_ID}, "
            f"got {manifest.get('manifestId')!r}"
        )
    if manifest.get("status") != "frozen":
        errors.append(f"{label}: manifest status must be frozen")
    if action_ids != EXPECTED_ACTION_IDS:
        errors.append(f"{label}: unexpected action order {action_ids!r}")
    if manifest.get("renderer", {}).get("type") != PNG_SEQUENCE_TYPE:
        errors.append(f"{label}: renderer type must be {PNG_SEQUENCE_TYPE}")

    for action in actions:
        action_id = action.get("actionId")
        asset = action.get("asset", {})
        expected_count = asset.get("frames")
        frame_dir = root / "actions" / str(action_id)
        frames = sorted(frame_dir.glob("frame_*.png"))
        expected_names = [
            f"frame_{index:03d}.png"
            for index in range(expected_count if isinstance(expected_count, int) else 0)
        ]

        if [frame.name for frame in frames] != expected_names:
            errors.append(f"{label}.{action_id}: frame sequence does not match manifest")
        if asset.get("type") != PNG_SEQUENCE_TYPE:
            errors.append(f"{label}.{action_id}: asset type must be {PNG_SEQUENCE_TYPE}")
        if not str(asset.get("path", "")).endswith("frame_%03d.png"):
            errors.append(f"{label}.{action_id}: asset path must target numbered PNG frames")

        for effect in action.get("effects", []):
            effect_asset = effect.get("asset", {})
            if effect_asset.get("type") != PNG_SEQUENCE_TYPE:
                errors.append(
                    f"{label}.{action_id}.{effect.get('effectId')}: "
                    f"effect type must be {PNG_SEQUENCE_TYPE}"
                )
            if not str(effect_asset.get("path", "")).endswith("frame_%03d.png"):
                errors.append(
                    f"{label}.{action_id}.{effect.get('effectId')}: "
                    "effect path must target numbered PNG frames"
                )

    allowed_metadata = {"action_manifest.json", LOCK_NAME}
    for path in sorted(root.rglob("*")):
        if not path.is_file() or path.name == ".DS_Store":
            continue
        relative_path = path.relative_to(root).as_posix()
        if relative_path not in allowed_metadata and path.suffix.lower() != ".png":
            errors.append(f"{label}: non-PNG runtime asset present: {relative_path}")

    for png_path in sorted(root.rglob("*.png")):
        with Image.open(png_path) as source:
            if source.mode != "RGBA":
                errors.append(f"{label}.{png_path.relative_to(root)}: expected RGBA")
            if source.size != (256, 256):
                errors.append(
                    f"{label}.{png_path.relative_to(root)}: "
                    f"expected 256x256, got {source.size}"
                )

    expected_files = lock.get("files", {})
    actual_files = tracked_files(root)
    if expected_files.keys() != actual_files.keys():
        missing = sorted(expected_files.keys() - actual_files.keys())
        extra = sorted(actual_files.keys() - expected_files.keys())
        if missing:
            errors.append(f"{label}: missing locked files: {missing}")
        if extra:
            errors.append(f"{label}: unlocked files present: {extra}")

    for relative_path in sorted(expected_files.keys() & actual_files.keys()):
        if expected_files[relative_path] != actual_files[relative_path]:
            errors.append(f"{label}: SHA-256 mismatch: {relative_path}")

    return errors


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--write-lock",
        action="store_true",
        help="Intentionally replace the V1 asset lock.",
    )
    args = parser.parse_args()

    if args.write_lock:
        write_lock()

    errors = verify_inventory(ASSET_ROOT, "app.v1")
    errors.extend(verify_png_only_pipeline())
    if PACKAGE_ASSET_ROOT.exists():
        errors.extend(verify_inventory(PACKAGE_ASSET_ROOT, "package.v1"))

    if errors:
        print("Frozen action verification failed:")
        for error in errors:
            print(f"- {error}")
        raise SystemExit(1)

    print(
        "Frozen action verification passed: all ten V1 actions use locked "
        "PNG sequences, with no Blender action sources."
    )


if __name__ == "__main__":
    main()
