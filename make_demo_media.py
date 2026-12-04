# Генерация демо-медиа для вопросов с картинкой/музыкой и медиа ответов
import math, struct, wave, os
from PIL import Image, ImageDraw

MEDIA = r'E:\Projects\QGame\games\demo\media'
os.makedirs(MEDIA, exist_ok=True)

SR = 22050

# --- картинка к вопросу: флаг Италии с «чёрным квадратом» (цензура) ---
cen = Image.new('RGB', (600, 400), 'white')
d = ImageDraw.Draw(cen)
d.rectangle([0, 0, 200, 400], fill=(0, 140, 70))
d.rectangle([200, 0, 400, 400], fill=(244, 244, 244))
d.rectangle([400, 0, 600, 400], fill=(205, 35, 45))
d.rectangle([225, 125, 375, 275], fill=(12, 12, 12))  # «чёрный квадрат»
cen.save(MEDIA + r'\flag_censored.png')

# --- картинка к ОТВЕТУ: тот же флаг без цензуры ---
flag = Image.new('RGB', (600, 400), 'white')
d = ImageDraw.Draw(flag)
d.rectangle([0, 0, 200, 400], fill=(0, 140, 70))
d.rectangle([200, 0, 400, 400], fill=(244, 244, 244))
d.rectangle([400, 0, 600, 400], fill=(205, 35, 45))
flag.save(MEDIA + r'\flag.png')

# --- мелодии: «Happy Birthday» чистая (ответ) и с «пиканьем» цензуры (вопрос) ---
NOTES = {
    'G4': 392.0, 'A4': 440.0, 'B4': 493.88, 'C5': 523.25, 'D5': 587.33,
}
melody = [
    ('G4', .35), ('G4', .15), ('A4', .5), ('G4', .5), ('C5', .5), ('B4', .9),
    ('G4', .35), ('G4', .15), ('A4', .5), ('G4', .5), ('D5', .5), ('C5', 1.1),
]

def build_wav(path, censored_idx=None):
    frames = bytearray()
    for i, (note, dur) in enumerate(melody):
        n = int(SR * dur)
        if i == censored_idx:
            # «пик» цензуры: громкий меандр 1050 Гц на всю длительность ноты
            for j in range(n):
                t = j / SR
                v = int(9000 * (1 if math.sin(2 * math.pi * 1050 * t) >= 0 else -1))
                frames += struct.pack('<h', v)
        else:
            f = NOTES[note]
            for j in range(n):
                t = j / SR
                # плавная атака/затухание, чтобы не щёлкало
                env = min(1.0, j / (SR * 0.02), (n - j) / (SR * 0.05))
                v = int(12000 * env * math.sin(2 * math.pi * f * t))
                frames += struct.pack('<h', v)
        frames += b'\x00\x00' * int(SR * 0.05)  # пауза между нотами
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(bytes(frames))

build_wav(MEDIA + r'\melody.wav')                 # чистая — медиа ответа
build_wav(MEDIA + r'\melody_censored.wav', 4)     # 5-я нота «запикана» — медиа вопроса

# --- картинка к ОТВЕТУ: флаг Японии (красный круг на белом) ---
jp = Image.new('RGB', (600, 400), (245, 245, 245))
d = ImageDraw.Draw(jp)
d.ellipse([220, 120, 380, 280], fill=(188, 0, 45))
jp.save(MEDIA + r'\jp.png')

# --- аудио к ОТВЕТУ: шесть нот = шесть струн гитары (E2 A2 D3 G3 B3 E4) ---
STRINGS = [82.41, 110.0, 146.83, 196.0, 246.94, 329.63]
frames6 = bytearray()
for f in STRINGS:
    n = int(SR * 0.45)
    for i in range(n):
        t = i / SR
        env = min(1.0, i / (SR * 0.01)) * max(0.0, (n - i) / n)  # щипок: быстрая атака, затухание
        v = int(12000 * env * math.sin(2 * math.pi * f * t))
        frames6 += struct.pack('<h', v)
    frames6 += b'\x00\x00' * int(SR * 0.08)

with wave.open(MEDIA + r'\strings.wav', 'wb') as w:
    w.setnchannels(1)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes(bytes(frames6))

for name in ['flag.png', 'flag_censored.png', 'melody.wav', 'melody_censored.wav', 'jp.png', 'strings.wav']:
    print(name + ':', os.path.getsize(os.path.join(MEDIA, name)), 'байт')
