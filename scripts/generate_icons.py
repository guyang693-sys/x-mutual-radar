# -*- coding: utf-8 -*-
"""生成 互关雷达 for X (X Mutual Radar) 多尺寸高清抗锯齿 PNG 图标。"""

import math
from pathlib import Path
from PIL import Image, ImageDraw


def draw_radar_icon(size: int) -> Image.Image:
    """使用 4x 超采样绘制深海蓝渐变圆角底 + 雷达弧光 + 白色双向互关箭头 + 高光探测点。"""
    scale = 4
    w = size * scale
    cx = w / 2.0
    cy = w / 2.0

    # 1. 创建渐变背景（深海蓝 #0A2540 -> X 亮蓝 #1D9BF0）
    bg = Image.new("RGBA", (w, w), (0, 0, 0, 0))
    px = bg.load()
    for y in range(w):
        for x in range(w):
            t = (x * 0.45 + y * 0.55) / w
            r = int(10 + (29 - 10) * t)
            g = int(38 + (145 - 38) * t)
            b = int(74 + (240 - 74) * t)
            px[x, y] = (r, g, b, 255)

    # 2. 圆角矩形遮罩
    mask = Image.new("L", (w, w), 0)
    mask_draw = ImageDraw.Draw(mask)
    radius = int(w * 0.23)
    mask_draw.rounded_rectangle([0, 0, w - 1, w - 1], radius=radius, fill=255)

    canvas = Image.new("RGBA", (w, w), (0, 0, 0, 0))
    canvas.paste(bg, (0, 0), mask)
    draw = ImageDraw.Draw(canvas, "RGBA")

    # 3. 雷达同心弧光
    ring_radii = [w * 0.37, w * 0.25]
    for idx, rr in enumerate(ring_radii):
        alpha = 65 if idx == 0 else 95
        stroke = max(2, int(w * 0.022))
        bbox = [cx - rr, cy - rr, cx + rr, cy + rr]
        draw.arc(bbox, start=-45, end=315, fill=(255, 255, 255, alpha), width=stroke)

    # 4. 雷达扫描扇形微光
    sector = Image.new("RGBA", (w, w), (0, 0, 0, 0))
    s_draw = ImageDraw.Draw(sector, "RGBA")
    sr = w * 0.37
    s_draw.pieslice([cx - sr, cy - sr, cx + sr, cy + sr], start=-65, end=-10, fill=(130, 224, 255, 48))
    canvas = Image.alpha_composite(canvas, sector)
    draw = ImageDraw.Draw(canvas, "RGBA")

    # 5. 白色双向互关箭头（上右箭头 + 下左箭头）
    lw = max(3, int(w * 0.072))
    half_len = w * 0.20
    y_top = cy - w * 0.105
    y_bot = cy + w * 0.105
    head = w * 0.095
    white = (255, 255, 255, 248)

    # 上箭头：左 -> 右
    x1, x2 = cx - half_len, cx + half_len
    draw.line([(x1, y_top), (x2 - lw * 0.2, y_top)], fill=white, width=lw)
    draw.polygon(
        [(x2 + head * 0.25, y_top), (x2 - head * 0.75, y_top - head * 0.72), (x2 - head * 0.75, y_top + head * 0.72)],
        fill=white,
    )
    # 圆头端点
    r_cap = lw / 2.0
    draw.ellipse([x1 - r_cap, y_top - r_cap, x1 + r_cap, y_top + r_cap], fill=white)

    # 下箭头：右 -> 左
    draw.line([(x1 + lw * 0.2, y_bot), (x2, y_bot)], fill=white, width=lw)
    draw.polygon(
        [(x1 - head * 0.25, y_bot), (x1 + head * 0.75, y_bot - head * 0.72), (x1 + head * 0.75, y_bot + head * 0.72)],
        fill=white,
    )
    draw.ellipse([x2 - r_cap, y_bot - r_cap, x2 + r_cap, y_bot + r_cap], fill=white)

    # 6. 雷达探测高光点（右上角亮青绿信号点）
    angle = math.radians(-38)
    px_dot = cx + math.cos(angle) * w * 0.37
    py_dot = cy + math.sin(angle) * w * 0.37
    dot_halo = w * 0.075
    dot_core = w * 0.045
    draw.ellipse(
        [px_dot - dot_halo, py_dot - dot_halo, px_dot + dot_halo, py_dot + dot_halo],
        fill=(74, 222, 128, 120),
    )
    draw.ellipse(
        [px_dot - dot_core, py_dot - dot_core, px_dot + dot_core, py_dot + dot_core],
        fill=(74, 222, 128, 255),
    )

    return canvas.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    out_dir = Path(__file__).resolve().parent.parent / "extension" / "icons"
    out_dir.mkdir(parents=True, exist_ok=True)
    for sz in (16, 32, 48, 128):
        img = draw_radar_icon(sz)
        dest = out_dir / f"icon{sz}.png"
        img.save(dest, format="PNG", optimize=True)
        print(f"Generated {dest} ({dest.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
