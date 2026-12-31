"""
Prepares resized LOD0 (512px) and LOD1 (256px) textures from raw Poly Haven
botanical sources in assets_raw/botanical/, baking *_alpha_1k.png into RGBA
diffuse textures so alpha-tested foliage works cleanly inside GLB/KTX2.
"""
import glob
import os
from PIL import Image

RAW_ROOT = "d:/flower 2/2/assets_raw/botanical"
STAGE_ROOT = "d:/flower 2/2/.tmp_tex_stage"

os.makedirs(STAGE_ROOT, exist_ok=True)

ASSETS = [
    "grass_medium_01",
    "grass_medium_02",
    "dandelion_01",
    "celandine_01",
    "fern_02",
    "flower_gazania",
    "flower_ursinia",
    "pine_sapling_small",
    "shrub_03",
    "shrub_sorrel_01",
    "rock_moss_set_01",
]

for asset_id in ASSETS:
    tex_dir = os.path.join(RAW_ROOT, asset_id, "textures")
    alpha_path = os.path.join(tex_dir, f"{asset_id}_alpha_1k.png")
    alpha_img = Image.open(alpha_path).convert("L") if os.path.exists(alpha_path) else None

    for lod, size in [("lod0", 512), ("lod1", 256)]:
        out_dir = os.path.join(STAGE_ROOT, asset_id, lod)
        os.makedirs(out_dir, exist_ok=True)

        for src_path in sorted(glob.glob(os.path.join(tex_dir, "*_1k.jpg"))):
            fname = os.path.basename(src_path)
            stem = os.path.splitext(fname)[0]
            im = Image.open(src_path).convert("RGBA")

            # Bake alpha mask into primary diffuse texture
            is_diff = "_diff_" in fname
            if is_diff and alpha_img is not None and f"{asset_id}_diff_" in fname:
                a_resized = alpha_img.resize(im.size, Image.Resampling.BILINEAR)
                im.putalpha(a_resized)

            resized = im.resize((size, size), Image.Resampling.LANCZOS)
            # Save raw RGBA binary + metadata JSON-free filename for Node ktx2-encoder
            raw_out = os.path.join(out_dir, f"{stem}.rgba")
            with open(raw_out, "wb") as f:
                f.write(resized.tobytes())
            # Also save PNG preview/fallback
            png_out = os.path.join(out_dir, f"{stem}.png")
            resized.save(png_out, optimize=True)

    print(f"Staged textures for {asset_id}")
