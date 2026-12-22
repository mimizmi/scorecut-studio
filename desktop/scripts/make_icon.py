from pathlib import Path
from PIL import Image, ImageDraw

out_dir = Path(__file__).resolve().parent.parent / "build"
out_dir.mkdir(parents=True, exist_ok=True)

size = 512
img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
draw = ImageDraw.Draw(img)

# Rounded square gradient background (deep royal blue -> indigo)
margin = 24
radius = 112
bg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
bg_px = bg.load()
for y in range(size):
    t = y / (size - 1)
    r = int(37 + (79 - 37) * t)
    g = int(99 + (70 - 99) * t)
    b = int(235 + (229 - 235) * t)
    for x in range(size):
        bg_px[x, y] = (r, g, b, 255)

mask = Image.new("L", (size, size), 0)
mdraw = ImageDraw.Draw(mask)
mdraw.rounded_rectangle([(margin, margin), (size - margin, size - margin)], radius=radius, fill=255)
img.paste(bg, (0, 0), mask)

# Subtle staff lines across middle
for idx in range(5):
    ly = 176 + idx * 36
    draw.line([(76, ly), (436, ly)], fill=(255, 255, 255, 55), width=4)

# Crisp white double-beamed eighth notes (beamed pair)
white = (255, 255, 255, 255)
# Notehead 1
draw.ellipse([(136, 304), (218, 366)], fill=white)
# Notehead 2
draw.ellipse([(286, 266), (368, 328)], fill=white)
# Stems
draw.rectangle([(202, 134), (218, 336)], fill=white)
draw.rectangle([(352, 108), (368, 298)], fill=white)
# Angled beam connecting stems
draw.polygon([(202, 134), (368, 108), (368, 146), (202, 172)], fill=white)
# Playhead highlight accent bar (golden amber)
draw.rounded_rectangle([(250, 140), (262, 378)], radius=6, fill=(251, 191, 36, 240))

png_path = out_dir / "icon.png"
ico_path = out_dir / "icon.ico"
img.save(png_path, format="PNG")
img.save(
    ico_path,
    format="ICO",
    sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
)
print(f"Generated {png_path} and {ico_path}")
