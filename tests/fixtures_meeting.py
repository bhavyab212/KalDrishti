"""Synthetic compressed-meeting JPEG fixture generator for meeting_triage worker tests."""
from __future__ import annotations

import base64
import json
import math
from pathlib import Path
import sys
import cv2
import numpy as np


def _draw_face(
    img: np.ndarray,
    cx: int,
    cy: int,
    *,
    scale: float = 1.0,
    yaw: float = 0.0,
    mouth_open: float = 0.0,
    blink: bool = False,
    skin: tuple[int, int, int] = (165, 190, 225),
    hair: tuple[int, int, int] = (35, 45, 70),
    glasses: bool = False,
    beard: bool = False,
    brow_thick: int = 4,
    aspect_w: float = 1.0,
) -> None:
    w = int(68 * scale * aspect_w)
    h = int(88 * scale)
    # Hair volume
    cv2.ellipse(img, (cx, cy - int(12 * scale)), (int(w * 1.06), int(h * 1.02)), 0, 170, 370, hair, -1, cv2.LINE_AA)
    # Neck
    neck_color = (max(0, skin[0] - 20), max(0, skin[1] - 20), max(0, skin[2] - 20))
    cv2.rectangle(
        img,
        (cx - int(22 * scale), cy + int(55 * scale)),
        (cx + int(22 * scale), cy + int(115 * scale)),
        neck_color,
        -1,
    )
    # Head oval + jaw contour
    cv2.ellipse(img, (cx, cy), (w, h), 0, 0, 360, skin, -1, cv2.LINE_AA)
    contour = (max(0, skin[0] - 45), max(0, skin[1] - 45), max(0, skin[2] - 45))
    cv2.ellipse(img, (cx, cy), (w, h), 0, 0, 360, contour, 2, cv2.LINE_AA)

    dx = int(yaw * w * 0.44)
    eye_y = cy - int(16 * scale)
    eye_sep = int(26 * scale * (1.0 - 0.35 * abs(yaw)))
    lx = cx + dx - eye_sep
    rx = cx + dx + eye_sep

    socket_color = (max(0, skin[0] - 28), max(0, skin[1] - 28), max(0, skin[2] - 25))
    for ex in (lx, rx):
        cv2.ellipse(img, (ex, eye_y), (int(14 * scale), int(8 * scale)), 0, 0, 360, socket_color, -1, cv2.LINE_AA)
        if blink:
            cv2.line(
                img,
                (ex - int(10 * scale), eye_y),
                (ex + int(10 * scale), eye_y),
                (35, 35, 40),
                max(2, int(2 * scale)),
                cv2.LINE_AA,
            )
        else:
            cv2.ellipse(img, (ex, eye_y), (int(11 * scale), int(6 * scale)), 0, 0, 360, (240, 240, 245), -1, cv2.LINE_AA)
            cv2.circle(img, (ex + int(yaw * 3 * scale), eye_y), max(2, int(5 * scale)), (45, 40, 35), -1, cv2.LINE_AA)
            cv2.circle(img, (ex + int(yaw * 3 * scale) - 1, eye_y - 1), max(1, int(2 * scale)), (20, 20, 20), -1)
        cv2.line(
            img,
            (ex - int(14 * scale), eye_y - int(14 * scale)),
            (ex + int(14 * scale), eye_y - int(15 * scale)),
            hair,
            max(2, int(brow_thick * scale)),
            cv2.LINE_AA,
        )

    if glasses:
        frame_color = (25, 25, 30)
        cv2.rectangle(
            img,
            (lx - int(17 * scale), eye_y - int(10 * scale)),
            (lx + int(17 * scale), eye_y + int(10 * scale)),
            frame_color,
            max(2, int(3 * scale)),
        )
        cv2.rectangle(
            img,
            (rx - int(17 * scale), eye_y - int(10 * scale)),
            (rx + int(17 * scale), eye_y + int(10 * scale)),
            frame_color,
            max(2, int(3 * scale)),
        )
        cv2.line(img, (lx + int(17 * scale), eye_y), (rx - int(17 * scale), eye_y), frame_color, max(2, int(2 * scale)))

    # Nose bridge + tip
    nx = cx + int(yaw * w * 0.65)
    ny = cy + int(12 * scale)
    nose_shadow = (max(0, skin[0] - 35), max(0, skin[1] - 35), max(0, skin[2] - 30))
    nose_tip = (max(0, skin[0] - 45), max(0, skin[1] - 45), max(0, skin[2] - 35))
    cv2.line(img, (cx + dx, eye_y + int(4 * scale)), (nx, ny), nose_shadow, max(2, int(4 * scale)), cv2.LINE_AA)
    cv2.ellipse(img, (nx, ny + int(4 * scale)), (int(11 * scale), int(6 * scale)), 0, 0, 180, nose_tip, 2, cv2.LINE_AA)

    # Mouth
    mx = cx + int(yaw * w * 0.45)
    my = cy + int(42 * scale)
    mw = int(20 * scale * (1.0 - 0.25 * abs(yaw)))
    mh = int((6 + 9 * mouth_open) * scale)
    cv2.ellipse(img, (mx, my), (mw, mh), 0, 0, 360, (110, 115, 185), -1, cv2.LINE_AA)
    if mouth_open > 0.2:
        cv2.ellipse(img, (mx, my), (max(2, int(mw * 0.7)), max(2, int(mh * 0.6))), 0, 0, 360, (45, 35, 55), -1, cv2.LINE_AA)
    else:
        cv2.line(img, (mx - int(18 * scale * (1.0 - 0.25 * abs(yaw))), my), (mx + int(18 * scale * (1.0 - 0.25 * abs(yaw))), my), (65, 55, 110), 2, cv2.LINE_AA)

    if beard:
        cv2.ellipse(img, (cx, cy + int(32 * scale)), (int(w * 0.86), int(h * 0.58)), 0, 15, 165, hair, max(4, int(14 * scale)), cv2.LINE_AA)


def _render_backdrop(bg_bgr: tuple[int, int, int] = (75, 85, 95)) -> np.ndarray:
    img = np.full((360, 640, 3), bg_bgr, dtype=np.uint8)
    # Subtle studio wall gradient + bookshelf block for realistic compressed stream context
    cv2.rectangle(img, (0, 0), (140, 360), (bg_bgr[0] - 12, bg_bgr[1] - 10, bg_bgr[2] - 8), -1)
    cv2.rectangle(img, (500, 35), (615, 210), (bg_bgr[0] + 15, bg_bgr[1] + 12, bg_bgr[2] + 10), -1)
    return img


def _add_noise(img: np.ndarray, rng: np.random.Generator, sigma: float = 2.0) -> np.ndarray:
    if sigma <= 0:
        return img
    noise = rng.normal(0.0, sigma, size=img.shape)
    out = np.clip(img.astype(np.float32) + noise, 0, 255).astype(np.uint8)
    return out


def encode_jpeg_bytes(img: np.ndarray, quality: int = 84) -> bytes:
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        raise RuntimeError("Failed to encode synthetic JPEG")
    return buf.tobytes()


def encode_jpeg_b64(img: np.ndarray, quality: int = 84) -> str:
    return base64.b64encode(encode_jpeg_bytes(img, quality=quality)).decode("ascii")


def _draw_person_a(img: np.ndarray, cx: int = 320, cy: int = 165, scale: float = 1.0, yaw: float = 0.0, mouth_open: float = 0.0, blink: bool = False) -> None:
    cv2.ellipse(img, (cx, 360), (int(140 * scale), int(95 * scale)), 0, 180, 360, (50, 70, 110), -1)
    _draw_face(img, cx, cy, scale=scale, yaw=yaw, mouth_open=mouth_open, blink=blink, skin=(165, 190, 225), hair=(35, 45, 70))


def _draw_person_b(img: np.ndarray, cx: int = 320, cy: int = 165, scale: float = 1.0, yaw: float = 0.0, mouth_open: float = 0.0) -> None:
    cv2.ellipse(img, (cx, 360), (int(150 * scale), int(100 * scale)), 0, 180, 360, (48, 38, 125), -1)
    _draw_face(
        img,
        cx,
        cy,
        scale=scale,
        yaw=yaw,
        mouth_open=mouth_open,
        skin=(105, 132, 175),
        hair=(185, 200, 215),
        glasses=True,
        beard=True,
        brow_thick=6,
        aspect_w=1.08,
    )


def generate_all_scenarios() -> dict[str, object]:
    rng = np.random.default_rng(20261201)

    # 1. Clean subtle-motion speaker (10 frames)
    clean_speaker = []
    for i in range(10):
        img = _render_backdrop()
        cx = 320 + int(round(3.0 * math.sin(i * 0.75)))
        cy = 165 + int(round(2.0 * math.cos(i * 0.55)))
        mouth = 0.15 + 0.65 * abs(math.sin(i * 0.9))
        _draw_person_a(img, cx=cx, cy=cy, yaw=0.04 * math.sin(i * 0.6), mouth_open=mouth, blink=(i == 4))
        img = _add_noise(img, rng, sigma=2.0)
        clean_speaker.append({"timestampMs": 1_000 + i * 500, "frameJpegBase64": encode_jpeg_b64(img, quality=85)})

    # 2. Static idle listener with natural subtle micro-noise (15 frames, 7.0s)
    static_idle = []
    for i in range(15):
        img = _render_backdrop()
        _draw_person_a(img, cx=320, cy=165, yaw=0.0, mouth_open=0.0)
        img = _add_noise(img, rng, sigma=2.4)
        static_idle.append({"timestampMs": 10_000 + i * 500, "frameJpegBase64": encode_jpeg_b64(img, quality=84)})

    # 3. Exact cyclic 3-frame replay loop repeated 4x (12 frames, ~6.05s)
    cycle_specs = [
        (308, 162, -0.14, 0.0),
        (320, 166, 0.02, 0.55),
        (332, 160, 0.18, 0.95),
    ]
    cycle_b64 = []
    for cx, cy, yaw, mouth in cycle_specs:
        img = _render_backdrop()
        _draw_person_a(img, cx=cx, cy=cy, yaw=yaw, mouth_open=mouth)
        cycle_b64.append(encode_jpeg_b64(img, quality=86))
    replay_loop = [
        {"timestampMs": 20_000 + i * 550, "frameJpegBase64": cycle_b64[i % 3]}
        for i in range(12)
    ]

    # 4. Multi-face transient (1 transient multi-face frame amidst single-face frames) + sustained (5 frames, 2 faces)
    multi_face_transient = []
    for i in range(5):
        img = _render_backdrop()
        if i == 2:
            _draw_person_a(img, cx=195, cy=170, scale=0.85, mouth_open=0.2)
            _draw_person_b(img, cx=445, cy=165, scale=0.85, mouth_open=0.3)
        else:
            _draw_person_a(img, cx=320 + i, cy=165, scale=1.0, mouth_open=0.2 * (i % 2))
        img = _add_noise(img, rng, sigma=1.8)
        multi_face_transient.append({"timestampMs": 30_000 + i * 500, "frameJpegBase64": encode_jpeg_b64(img, quality=85)})

    multi_face_sustained = []
    sharpest_multi_b64 = ""
    for i in range(5):
        img = _render_backdrop()
        _draw_person_a(img, cx=195, cy=170, scale=0.85, mouth_open=0.1 + 0.15 * i)
        _draw_person_b(img, cx=445, cy=165, scale=0.85, mouth_open=0.2 + 0.1 * i)
        img = _add_noise(img, rng, sigma=1.5)
        if i != 2:
            # Slightly softer focus on non-peak frames so frame 2 is unambiguously the sharpest
            img = cv2.GaussianBlur(img, (5, 5), 1.3)
        b64 = encode_jpeg_b64(img, quality=88 if i == 2 else 78)
        if i == 2:
            sharpest_multi_b64 = b64
        multi_face_sustained.append({"timestampMs": 40_000 + i * 500, "frameJpegBase64": b64})

    # 5. Extreme yaw / off-screen gaze (12 frames spanning 6.05s)
    extreme_yaw = []
    for i in range(12):
        img = _render_backdrop()
        yaw_val = 0.94 + 0.03 * math.sin(i * 0.8)
        _draw_person_a(img, cx=320 + (i % 3), cy=165, yaw=yaw_val, mouth_open=0.15 * (i % 4))
        img = _add_noise(img, rng, sigma=1.8)
        extreme_yaw.append({"timestampMs": 50_000 + i * 550, "frameJpegBase64": encode_jpeg_b64(img, quality=85)})

    # 6. Person-swap sequence (5 frames Face A -> 5 frames Face B)
    person_swap_a = []
    for i in range(5):
        img = _render_backdrop()
        _draw_person_a(img, cx=320 + (i - 2), cy=165, mouth_open=0.2 * (i % 3))
        img = _add_noise(img, rng, sigma=1.8)
        person_swap_a.append({"timestampMs": 60_000 + i * 500, "frameJpegBase64": encode_jpeg_b64(img, quality=85)})

    person_swap_b = []
    for i in range(5):
        img = _render_backdrop()
        _draw_person_b(img, cx=320 + (i - 2), cy=165, mouth_open=0.25 * (i % 3))
        img = _add_noise(img, rng, sigma=1.8)
        person_swap_b.append({"timestampMs": 62_500 + i * 500, "frameJpegBase64": encode_jpeg_b64(img, quality=85)})

    # 7. Corrupt base64 / truncated JPEG followed by valid frame
    valid_img = _render_backdrop()
    _draw_person_a(valid_img, cx=320, cy=165, mouth_open=0.2)
    valid_bytes = encode_jpeg_bytes(valid_img, quality=85)
    truncated_b64 = base64.b64encode(valid_bytes[:36]).decode("ascii")
    valid_b64 = base64.b64encode(valid_bytes).decode("ascii")

    return {
        "cleanSpeaker": clean_speaker,
        "staticIdle": static_idle,
        "replayLoop": replay_loop,
        "multiFaceTransient": multi_face_transient,
        "multiFaceSustained": multi_face_sustained,
        "sharpestMultiFrameB64": sharpest_multi_b64,
        "extremeYaw": extreme_yaw,
        "personSwapA": person_swap_a,
        "personSwapB": person_swap_b,
        "corruptBase64": "not!valid@base64###",
        "truncatedJpeg": truncated_b64,
        "validSingle": {"timestampMs": 70_000, "frameJpegBase64": valid_b64},
    }


def main(argv: list[str]) -> int:
    data = generate_all_scenarios()
    if "--json" in argv or len(argv) < 2:
        print(json.dumps(data))
        return 0
    out_dir = Path(argv[1])
    out_dir.mkdir(parents=True, exist_ok=True)
    for key, val in data.items():
        if isinstance(val, list):
            sub = out_dir / key
            sub.mkdir(parents=True, exist_ok=True)
            for idx, item in enumerate(val):
                (sub / f"frame_{idx:03d}.jpg").write_bytes(base64.b64decode(item["frameJpegBase64"]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
