from pathlib import Path
from PIL import Image
import sys

image = Path(sys.argv[1])
background = Image.open(image).convert("RGBA")
foreground = Image.open(Path(__file__).with_name("watermark.png")).convert("RGBA")
layer = Image.new("RGBA", background.size, (0, 0, 0, 0))
layer.paste(foreground, (background.width - foreground.width, 0))
output = image.with_stem(f"{image.stem}.watermark")
Image.alpha_composite(background, layer).save(output)
print(output)