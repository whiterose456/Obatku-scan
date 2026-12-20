"""FastAPI inference server wrapping mobilenetv3_saved_model for the Next.js frontend."""

import io
import time
from typing import Literal

import numpy as np
import tensorflow as tf
import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image, ImageDraw

MODEL_DIR = "mobilenetv3_saved_model"
INPUT_SIZE = (224, 224)
NUM_CLASSES = 7

NormalizationMode = Literal["minus1_1", "zero_1", "raw_255"]

MODE_LABELS = {
    "minus1_1": "[-1, 1] (MobileNetV3 standard)",
    "zero_1": "[0, 1] (Normalized)",
    "raw_255": "[0, 255] (Raw uint8)",
}

NORMALIZERS = {
    "minus1_1": lambda arr: (arr / 127.5) - 1.0,
    "zero_1": lambda arr: arr / 255.0,
    "raw_255": lambda arr: arr,
}

app = FastAPI(title="ObatKu SafeScan MobileNetV3 API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

print(f"Loading SavedModel from {MODEL_DIR}...")
_loaded_model = tf.saved_model.load(MODEL_DIR)
_signature = _loaded_model.signatures["serving_default"]
INPUT_KEY = list(_signature.structured_input_signature[1].keys())[0]
OUTPUT_KEY = list(_signature.structured_outputs.keys())[0]
print(f"Model ready | input={INPUT_KEY} | output={OUTPUT_KEY} | TF={tf.__version__}")


def _preprocess(image: Image.Image, mode: NormalizationMode) -> tf.Tensor:
    rgb = image.convert("RGB").resize(INPUT_SIZE, Image.Resampling.BILINEAR)
    arr = np.asarray(rgb, dtype=np.float32)
    arr = NORMALIZERS[mode](arr)
    return tf.constant(np.expand_dims(arr, axis=0), dtype=tf.float32)


def _to_probs(raw: np.ndarray) -> tuple[np.ndarray, bool]:
    is_prob = bool(np.all(raw >= 0.0) and np.isclose(np.sum(raw), 1.0, atol=1e-3))
    if is_prob:
        return raw, True
    return tf.nn.softmax(raw).numpy(), False


def _infer(image: Image.Image, mode: NormalizationMode) -> dict:
    t0 = time.perf_counter()
    tensor = _preprocess(image, mode)
    outputs = _signature(**{INPUT_KEY: tensor})
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    raw = outputs[OUTPUT_KEY].numpy()[0]
    probs, already_softmax = _to_probs(raw)
    order = np.argsort(probs)[::-1]
    top_idx = int(order[0])
    top_conf = float(probs[top_idx])
    second_conf = float(probs[int(order[1])])
    return {
        "mode": mode,
        "modeLabel": MODE_LABELS[mode],
        "probabilities": [float(p) for p in probs],
        "rawSum": float(np.sum(raw)),
        "alreadySoftmax": already_softmax,
        "topIndex": top_idx,
        "topConfidence": top_conf,
        "margin": top_conf - second_conf,
        "latencyMs": round(elapsed_ms, 2),
    }


def _make_synthetic_samples() -> dict[str, Image.Image]:
    samples: dict[str, Image.Image] = {}
    for name, color in [
        ("Solid Red", (239, 68, 68)),
        ("Solid Green", (34, 197, 94)),
        ("Solid Blue", (59, 130, 246)),
        ("Solid White", (255, 255, 255)),
        ("Solid Black", (0, 0, 0)),
    ]:
        samples[name] = Image.new("RGB", INPUT_SIZE, color)

    blister = Image.new("RGB", INPUT_SIZE, (226, 232, 240))
    draw = ImageDraw.Draw(blister)
    draw.rounded_rectangle(
        [24, 34, 200, 190], radius=18, fill=(248, 250, 252), outline=(148, 163, 184), width=3
    )
    for cx in (66, 112, 158):
        for cy in (80, 142):
            draw.ellipse(
                [cx - 18, cy - 18, cx + 18, cy + 18],
                fill=(239, 68, 68),
                outline=(185, 28, 28),
                width=2,
            )
    samples["Mock Blister Pack"] = blister

    grad = np.linspace(0, 255, INPUT_SIZE[0], dtype=np.uint8)
    grad_img = np.broadcast_to(grad[None, :, None], (INPUT_SIZE[1], INPUT_SIZE[0], 3)).copy()
    samples["Grayscale Gradient"] = Image.fromarray(grad_img, mode="RGB")
    return samples


@app.get("/health")
def health():
    return {
        "status": "ok",
        "modelDir": MODEL_DIR,
        "inputKey": INPUT_KEY,
        "outputKey": OUTPUT_KEY,
        "inputSize": list(INPUT_SIZE),
        "numClasses": NUM_CLASSES,
        "tfVersion": tf.__version__,
    }


@app.post("/predict")
async def predict(
    file: UploadFile = File(...),
    mode: NormalizationMode = Form("minus1_1"),
):
    try:
        content = await file.read()
        image = Image.open(io.BytesIO(content))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid image file: {exc}") from exc

    primary = _infer(image, mode)
    comparison = {}
    for m in NORMALIZERS:
        res = primary if m == mode else _infer(image, m)
        comparison[m] = {
            "modeLabel": MODE_LABELS[m],
            "topIndex": res["topIndex"],
            "topConfidence": res["topConfidence"],
            "latencyMs": res["latencyMs"],
        }

    return {
        **primary,
        "imageInfo": {
            "name": file.filename,
            "width": image.size[0],
            "height": image.size[1],
            "mode": image.mode,
        },
        "comparison": comparison,
    }


@app.get("/selftest")
def selftest(mode: NormalizationMode = "minus1_1"):
    samples = _make_synthetic_samples()
    results_by_mode = {}
    for m in NORMALIZERS:
        rows = []
        preds = []
        sums = []
        latencies = []
        saturated = 0
        for sname, simg in samples.items():
            res = _infer(simg, m)
            preds.append(res["topIndex"])
            sums.append(res["rawSum"])
            latencies.append(res["latencyMs"])
            if res["topConfidence"] > 0.999:
                saturated += 1
            rows.append(
                {
                    "testImage": sname,
                    "topIndex": res["topIndex"],
                    "confidence": res["topConfidence"],
                    "probSum": round(res["rawSum"], 5),
                    "latencyMs": res["latencyMs"],
                }
            )
        results_by_mode[m] = {
            "modeLabel": MODE_LABELS[m],
            "rows": rows,
            "uniqueClasses": len(set(preds)),
            "totalSamples": len(samples),
            "allSoftmax": all(abs(s - 1.0) < 1e-3 for s in sums),
            "saturated": saturated,
            "avgLatencyMs": round(float(np.mean(latencies)), 2),
        }

    return {
        "activeMode": mode,
        "numClasses": NUM_CLASSES,
        "resultsByMode": results_by_mode,
    }


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000)
