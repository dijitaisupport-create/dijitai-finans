"""Paket 09.2: sentetik belgelerden fotoğraf benzeri bozulmuş kopyalar üretir (ölçüm için; gerçek belge değildir).
Kullanım: python3 bozuk_uret.py <kaynak klasör> <çıktı klasörü>
Düzeyler: orta (3° dönme, hafif bulanık), zor (7° dönme, gölge, solukluk), perspektif (eğik çekim),
soluk (çok soluk termal kağıt), yan (90° yan çekilmiş)."""
import sys, glob, os, shutil, random
from PIL import Image, ImageFilter, ImageEnhance
import numpy as np

src, dst = sys.argv[1], sys.argv[2]
random.seed(7); np.random.seed(7)

def table(im, w, h, pad=(0.25, 0.15)):
    c = Image.new('L', (int(w * (1 + pad[0])), int(h * (1 + pad[1]))), 90)
    c.paste(im, (int(w * pad[0] / 2), int(h * pad[1] / 2)))
    return c

def finish(c, noise, blur, grad, q, out):
    a = np.asarray(c).astype(np.int16)
    g = np.linspace(0, grad, a.shape[1])[None, :]
    a = a + g + np.random.normal(0, noise, a.shape)
    c = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(blur))
    c.convert('RGB').save(out, quality=q)

def coeffs(src_pts, dst_pts):
    A = []
    for (x, y), (u, v) in zip(dst_pts, src_pts):
        A.append([x, y, 1, 0, 0, 0, -u * x, -u * y]); A.append([0, 0, 0, x, y, 1, -v * x, -v * y])
    b = np.array([p for pt in src_pts for p in pt], dtype=float)
    return np.linalg.solve(np.array(A, dtype=float), b)

for f in sorted(glob.glob(src + '/*.jpg')):
    base = os.path.basename(f)[:-4]
    im = Image.open(f).convert('L'); w, h = im.size
    for level in ('orta', 'zor', 'perspektif', 'soluk', 'yan'):
        os.makedirs(f'{dst}/{level}', exist_ok=True)
        out = f'{dst}/{level}/{base}.jpg'
        if level == 'orta':
            c = ImageEnhance.Contrast(table(im, w, h).rotate(3, resample=Image.BICUBIC, fillcolor=90)).enhance(0.85)
            finish(c, 8, 0.8, -20, 70, out)
        elif level == 'zor':
            c = ImageEnhance.Contrast(table(im, w, h).rotate(7, resample=Image.BICUBIC, fillcolor=90)).enhance(0.6)
            finish(c, 14, 1.4, -45, 55, out)
        elif level == 'perspektif':
            c = table(im, w, h, (0.4, 0.3)); W, H = c.size
            # kağıdın üst kenarı daralmış gibi (telefon eğik tutulmuş)
            dst_quad = [(W * 0.12, H * 0.08), (W * 0.86, H * 0.12), (W * 0.95, H * 0.93), (W * 0.04, H * 0.9)]
            src_quad = [(0, 0), (W, 0), (W, H), (0, H)]
            k = coeffs(src_quad, dst_quad)
            c = c.transform((W, H), Image.PERSPECTIVE, tuple(k), resample=Image.BICUBIC, fillcolor=90)
            finish(ImageEnhance.Contrast(c).enhance(0.8), 8, 0.7, -25, 70, out)
        elif level == 'soluk':
            c = Image.eval(table(im, w, h), lambda p: 255 - int((255 - p) * 0.35))
            finish(c, 6, 0.6, -15, 70, out)
        else:
            c = table(im, w, h).rotate(90, expand=True, fillcolor=90)
            finish(c, 6, 0.6, -10, 75, out)
        shutil.copy(f'{src}/{base}.expected.json', f'{dst}/{level}/{base}.expected.json')
print('ok')
