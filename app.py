import time
import numpy as np
import pandas as pd
import streamlit as st
import tensorflow as tf
from PIL import Image, ImageDraw

MODEL_DIR = "mobilenetv3_saved_model"
INPUT_SIZE = (224, 224)
NUM_CLASSES = 7

PREPROCESSING_MODES = {
    "[-1, 1]  (MobileNetV3 standard)": lambda arr: (arr / 127.5) - 1.0,
    "[0, 1]   (Normalized)": lambda arr: arr / 255.0,
    "[0, 255] (Raw uint8)": lambda arr: arr,
}

st.set_page_config(
    page_title="ObatKu SafeScan • MobileNetV3 Demo",
    page_icon="💊",
    layout="wide",
    initial_sidebar_state="expanded",
)

# --- Custom Styling (Clean Clinical Theme) ---
st.markdown(
    """
    <style>
      .block-container {
        padding-top: 1.5rem;
        padding-bottom: 2.5rem;
        max-width: 1180px;
      }
      .hero-banner {
        background: linear-gradient(135deg, #0f766e 0%, #0d9488 55%, #14b8a6 100%);
        color: #ffffff;
        padding: 1.6rem 1.9rem;
        border-radius: 16px;
        margin-bottom: 1.25rem;
        box-shadow: 0 8px 24px rgba(15, 118, 110, 0.18);
      }
      .hero-banner h1 {
        margin: 0 0 0.35rem 0;
        font-size: 1.9rem;
        font-weight: 700;
        letter-spacing: -0.02em;
        color: #ffffff;
      }
      .hero-banner p {
        margin: 0;
        font-size: 0.98rem;
        opacity: 0.92;
        color: #f0fdfa;
      }
      .hero-badges {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
        margin-top: 0.85rem;
      }
      .hero-badge {
        background: rgba(255, 255, 255, 0.18);
        border: 1px solid rgba(255, 255, 255, 0.28);
        color: #ffffff;
        padding: 0.22rem 0.65rem;
        border-radius: 999px;
        font-size: 0.78rem;
        font-weight: 600;
      }
      .pred-card {
        background: #f0fdfa;
        border: 1px solid #99f6e4;
        border-left: 6px solid #0d9488;
        border-radius: 14px;
        padding: 1.15rem 1.35rem;
        margin-bottom: 1rem;
      }
      .pred-card.low-conf {
        background: #fffbeb;
        border-color: #fde68a;
        border-left-color: #f59e0b;
      }
      .pred-label {
        font-size: 0.78rem;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        font-weight: 700;
        color: #0f766e;
        margin-bottom: 0.25rem;
      }
      .pred-card.low-conf .pred-label {
        color: #b45309;
      }
      .pred-title {
        font-size: 1.65rem;
        font-weight: 800;
        color: #134e4a;
        line-height: 1.2;
        margin: 0;
      }
      .pred-card.low-conf .pred-title {
        color: #78350f;
      }
      .pred-sub {
        font-size: 0.9rem;
        color: #475569;
        margin-top: 0.35rem;
      }
      .prob-row {
        margin-bottom: 0.65rem;
      }
      .prob-header {
        display: flex;
        justify-content: space-between;
        font-size: 0.88rem;
        margin-bottom: 0.2rem;
        font-weight: 600;
        color: var(--text-color, inherit);
      }
      .prob-track {
        background: rgba(148, 163, 184, 0.28);
        height: 10px;
        border-radius: 999px;
        overflow: hidden;
      }
      .prob-fill {
        background: linear-gradient(90deg, #0d9488, #2dd4bf);
        height: 100%;
        border-radius: 999px;
      }
      .prob-fill.secondary {
        background: #94a3b8;
      }
      .meta-chip {
        display: inline-block;
        background: rgba(148, 163, 184, 0.16);
        border: 1px solid rgba(148, 163, 184, 0.32);
        color: var(--text-color, inherit);
        padding: 0.2rem 0.55rem;
        border-radius: 6px;
        font-size: 0.78rem;
        margin-right: 0.35rem;
        margin-top: 0.25rem;
      }
      .status-pass {
        color: #0f766e;
        font-weight: 700;
      }
      .status-warn {
        color: #b45309;
        font-weight: 700;
      }
    </style>
    """,
    unsafe_allow_html=True,
)


@st.cache_resource(show_spinner="Loading MobileNetV3 SavedModel...")
def load_model(model_dir: str):
    """Load the TensorFlow SavedModel and return its serving_default signature."""
    loaded = tf.saved_model.load(model_dir)
    sig = loaded.signatures["serving_default"]
    input_key = list(sig.structured_input_signature[1].keys())[0]
    output_key = list(sig.structured_outputs.keys())[0]
    return sig, input_key, output_key


def preprocess_image(image: Image.Image, mode: str) -> tf.Tensor:
    """Resize an RGB PIL image to 224x224 and apply the selected normalization."""
    rgb_image = image.convert("RGB").resize(INPUT_SIZE, Image.Resampling.BILINEAR)
    arr = np.asarray(rgb_image, dtype=np.float32)
    arr = PREPROCESSING_MODES[mode](arr)
    return tf.constant(np.expand_dims(arr, axis=0), dtype=tf.float32)


def to_probabilities(raw_output: np.ndarray) -> tuple[np.ndarray, bool]:
    """Return (probabilities, already_softmax)."""
    is_prob = bool(np.all(raw_output >= 0.0) and np.isclose(np.sum(raw_output), 1.0, atol=1e-3))
    if is_prob:
        return raw_output, True
    return tf.nn.softmax(raw_output).numpy(), False


def run_inference(sig, input_key: str, output_key: str, image: Image.Image, mode: str):
    t0 = time.perf_counter()
    input_tensor = preprocess_image(image, mode)
    outputs = sig(**{input_key: input_tensor})
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    raw_scores = outputs[output_key].numpy()[0]
    probs, already_softmax = to_probabilities(raw_scores)
    return probs, raw_scores, already_softmax, elapsed_ms


def make_synthetic_samples() -> dict[str, Image.Image]:
    """Generate deterministic test images to verify model responsiveness."""
    samples = {}

    def solid(name: str, color: tuple[int, int, int]):
        samples[name] = Image.new("RGB", INPUT_SIZE, color)

    solid("Solid Red", (239, 68, 68))
    solid("Solid Green", (34, 197, 94))
    solid("Solid Blue", (59, 130, 246))
    solid("Solid White", (255, 255, 255))
    solid("Solid Black", (0, 0, 0))

    # Pill-like blister mockup (synthetic visual sanity test)
    blister = Image.new("RGB", INPUT_SIZE, (226, 232, 240))
    draw = ImageDraw.Draw(blister)
    draw.rounded_rectangle([24, 34, 200, 190], radius=18, fill=(248, 250, 252), outline=(148, 163, 184), width=3)
    for cx in (66, 112, 158):
        for cy in (80, 142):
            draw.ellipse([cx - 18, cy - 18, cx + 18, cy + 18], fill=(239, 68, 68), outline=(185, 28, 28), width=2)
    samples["Mock Blister Pack"] = blister

    # Horizontal gradient
    grad = np.linspace(0, 255, INPUT_SIZE[0], dtype=np.uint8)
    grad_img = np.broadcast_to(grad[None, :, None], (INPUT_SIZE[1], INPUT_SIZE[0], 3)).copy()
    samples["Grayscale Gradient"] = Image.fromarray(grad_img, mode="RGB")

    return samples


# --- Header ---
st.markdown(
    """
    <div class="hero-banner">
      <h1>💊 ObatKu SafeScan — MobileNetV3 Demo</h1>
      <p>Interactive local testbench for image classification, confidence analysis, and model verification.</p>
      <div class="hero-badges">
        <span class="hero-badge">TensorFlow SavedModel</span>
        <span class="hero-badge">Input: 224 × 224 RGB</span>
        <span class="hero-badge">Output: 7 Classes (Softmax)</span>
      </div>
    </div>
    """,
    unsafe_allow_html=True,
)

# --- Load Model ---
try:
    infer, input_key, output_key = load_model(MODEL_DIR)
except Exception as exc:
    st.error(f"Failed to load model from `{MODEL_DIR}`: {exc}")
    st.stop()

# --- Sidebar ---
with st.sidebar:
    st.markdown("### ⚙️ Inference Settings")

    selected_mode = st.selectbox(
        "Pixel normalization",
        options=list(PREPROCESSING_MODES.keys()),
        index=0,
        help=(
            "Diagnostics on this SavedModel show [0, 255] saturates outputs to 100%, "
            "indicating there is no built-in Rescaling layer. Use [-1, 1] or [0, 1] to match training."
        ),
    )

    confidence_threshold = st.slider(
        "Confidence warning threshold",
        min_value=0.10,
        max_value=0.95,
        value=0.50,
        step=0.05,
        help="Predictions below this threshold will be highlighted as low confidence.",
    )

    st.markdown("---")
    st.markdown("### 🏷️ Class Labels (7 Classes)")
    st.caption(
        "Edit labels below to match the exact class order from your training notebook "
        "(e.g. `train_ds.class_names`)."
    )
    default_labels = "\n".join(f"Class {i}" for i in range(NUM_CLASSES))
    labels_text = st.text_area(
        "One label per line",
        value=default_labels,
        height=185,
        label_visibility="collapsed",
    )

    class_names = [line.strip() for line in labels_text.splitlines() if line.strip()]
    if len(class_names) != NUM_CLASSES:
        st.warning(f"Expected {NUM_CLASSES} labels, got {len(class_names)}. Using defaults.")
        class_names = [f"Class {i}" for i in range(NUM_CLASSES)]

    st.markdown("---")
    st.markdown("### ℹ️ Model Info")
    st.code(
        f"Path: {MODEL_DIR}\n"
        f"Input: {input_key} (1, 224, 224, 3)\n"
        f"Output: {output_key} (1, {NUM_CLASSES})\n"
        f"TF: {tf.__version__}",
        language="text",
    )

# --- Main Tabs ---
tab_predict, tab_batch, tab_selftest = st.tabs(
    ["🔍 Scan & Classify", "🗂️ Batch Test", "🧪 Model Self-Test"]
)

# --- Tab 1: Single Image Scan & Classify ---
with tab_predict:
    col_left, col_right = st.columns([1.05, 1.15], gap="large")

    with col_left:
        st.markdown("#### 1. Choose Input Image")
        src_upload, src_camera, src_sample = st.tabs(["Upload", "Camera", "Sample"])

        image = None
        image_name = None

        with src_upload:
            uploaded = st.file_uploader(
                "Upload a medicine photo (PNG, JPG, JPEG, WEBP)",
                type=["png", "jpg", "jpeg", "webp"],
                label_visibility="collapsed",
            )
            if uploaded is not None:
                image = Image.open(uploaded)
                image_name = uploaded.name

        with src_camera:
            cam_file = st.camera_input("Capture image")
            if cam_file is not None and image is None:
                image = Image.open(cam_file)
                image_name = "Camera capture"

        with src_sample:
            samples = make_synthetic_samples()
            use_sample = st.checkbox("Use a synthetic test image", value=False)
            sample_choice = st.selectbox("Select sample", list(samples.keys()), disabled=not use_sample)
            if use_sample and image is None:
                image = samples[sample_choice]
                image_name = f"Synthetic: {sample_choice}"

        if image is not None:
            st.image(image, caption=f"{image_name} ({image.size[0]}×{image.size[1]} px)", use_container_width=True)
            st.markdown(
                f"<span class='meta-chip'>Mode: {image.mode}</span>"
                f"<span class='meta-chip'>Original: {image.size[0]}×{image.size[1]}</span>"
                f"<span class='meta-chip'>Model input: 224×224 RGB</span>",
                unsafe_allow_html=True,
            )

    with col_right:
        st.markdown("#### 2. Prediction Results")
        if image is None:
            st.info(
                "Upload a medicine photo, take one with the camera, or switch to the **Sample** tab "
                "to run a quick prediction."
            )
        else:
            probs, raw_scores, already_softmax, elapsed_ms = run_inference(
                infer, input_key, output_key, image, selected_mode
            )
            order = np.argsort(probs)[::-1]
            top_idx = int(order[0])
            top_label = class_names[top_idx]
            top_conf = float(probs[top_idx])
            second_conf = float(probs[int(order[1])])
            margin = top_conf - second_conf
            low_conf = top_conf < confidence_threshold

            card_cls = "pred-card low-conf" if low_conf else "pred-card"
            status_text = (
                "LOW CONFIDENCE — CHECK LIGHTING OR LABELS"
                if low_conf
                else "TOP PREDICTION"
            )
            st.markdown(
                f"""
                <div class="{card_cls}">
                  <div class="pred-label">{status_text}</div>
                  <div class="pred-title">{top_label}</div>
                  <div class="pred-sub">
                    Confidence: <strong>{top_conf:.2%}</strong> &nbsp;•&nbsp;
                    Margin vs #2: <strong>{margin:.2%}</strong> &nbsp;•&nbsp;
                    Inference: <strong>{elapsed_ms:.1f} ms</strong>
                  </div>
                </div>
                """,
                unsafe_allow_html=True,
            )

            m1, m2, m3 = st.columns(3)
            m1.metric("Top-1 Confidence", f"{top_conf:.1%}")
            m2.metric("Confidence Margin", f"{margin:.1%}")
            m3.metric("Latency", f"{elapsed_ms:.0f} ms")

            st.markdown("##### Class Probabilities (Ranked)")
            for rank, idx in enumerate(order):
                p = float(probs[int(idx)])
                fill_cls = "prob-fill" if rank == 0 else "prob-fill secondary"
                pct = max(0.0, min(100.0, p * 100.0))
                st.markdown(
                    f"""
                    <div class="prob-row">
                      <div class="prob-header">
                        <span>#{rank + 1} &nbsp;{class_names[int(idx)]}</span>
                        <span>{pct:.2f}%</span>
                      </div>
                      <div class="prob-track">
                        <div class="{fill_cls}" style="width:{pct:.2f}%;"></div>
                      </div>
                    </div>
                    """,
                    unsafe_allow_html=True,
                )

            with st.expander("Technical Details & Normalization Check"):
                st.write(
                    f"**Output already softmax:** `{already_softmax}` "
                    f"(sum = `{float(np.sum(raw_scores)):.6f}`)"
                )
                comp_rows = []
                for mname in PREPROCESSING_MODES:
                    p_m, _, _, ms_m = run_inference(infer, input_key, output_key, image, mname)
                    idx_m = int(np.argmax(p_m))
                    comp_rows.append(
                        {
                            "Normalization": mname,
                            "Top Class": class_names[idx_m],
                            "Confidence": f"{float(p_m[idx_m]):.2%}",
                            "Latency (ms)": round(ms_m, 1),
                        }
                    )
                st.dataframe(pd.DataFrame(comp_rows), use_container_width=True, hide_index=True)

# --- Tab 2: Batch Test ---
with tab_batch:
    st.markdown("#### Batch Classification Test")
    st.caption("Upload multiple images at once to compare predictions and verify consistency across photos.")
    batch_files = st.file_uploader(
        "Upload multiple images",
        type=["png", "jpg", "jpeg", "webp"],
        accept_multiple_files=True,
        key="batch_uploader",
    )
    if batch_files:
        rows = []
        cols = st.columns(3)
        for i, f in enumerate(batch_files):
            img = Image.open(f)
            probs, _, _, ms = run_inference(infer, input_key, output_key, img, selected_mode)
            top_idx = int(np.argmax(probs))
            top_conf = float(probs[top_idx])
            rows.append(
                {
                    "File": f.name,
                    "Predicted Class": class_names[top_idx],
                    "Confidence": f"{top_conf:.2%}",
                    "Status": "OK" if top_conf >= confidence_threshold else "Low Conf",
                    "Latency (ms)": round(ms, 1),
                }
            )
            with cols[i % 3]:
                st.image(img, caption=f"{f.name}\n→ {class_names[top_idx]} ({top_conf:.1%})", use_container_width=True)
        st.dataframe(pd.DataFrame(rows), use_container_width=True, hide_index=True)
    else:
        st.info("Upload two or more images to run a batch test.")

# --- Tab 3: Model Self-Test ---
with tab_selftest:
    st.markdown("#### Automated Model Sanity & Responsiveness Test")
    st.caption(
        "Verifies that the SavedModel loads properly, outputs valid 7-class probabilities, "
        "produces distinct predictions across different inputs, and checks normalization sensitivity."
    )

    if st.button("▶️ Run Model Self-Test", type="primary"):
        samples = make_synthetic_samples()
        with st.spinner("Running diagnostic suite..."):
            results_by_mode = {}
            for mname in PREPROCESSING_MODES:
                mode_rows = []
                preds = []
                sums = []
                latencies = []
                saturated_count = 0
                for sname, simg in samples.items():
                    probs, raw, is_sm, ms = run_inference(infer, input_key, output_key, simg, mname)
                    top_idx = int(np.argmax(probs))
                    top_p = float(probs[top_idx])
                    preds.append(top_idx)
                    sums.append(float(np.sum(raw)))
                    latencies.append(ms)
                    if top_p > 0.999:
                        saturated_count += 1
                    mode_rows.append(
                        {
                            "Test Image": sname,
                            "Top Class": class_names[top_idx],
                            "Confidence": f"{top_p:.2%}",
                            "Prob Sum": round(float(np.sum(raw)), 5),
                            "Latency (ms)": round(ms, 1),
                        }
                    )
                results_by_mode[mname] = {
                    "rows": mode_rows,
                    "unique_classes": len(set(preds)),
                    "all_softmax": all(abs(s - 1.0) < 1e-3 for s in sums),
                    "saturated": saturated_count,
                    "avg_ms": float(np.mean(latencies)),
                }

        active = results_by_mode[selected_mode]
        c1, c2, c3, c4 = st.columns(4)
        c1.metric("Output Shape", f"(1, {NUM_CLASSES})")
        c2.metric("Distinct Classes Hit", f"{active['unique_classes']} / {len(samples)}")
        c3.metric("Saturated (>99.9%)", f"{active['saturated']} / {len(samples)}")
        c4.metric("Avg Latency", f"{active['avg_ms']:.1f} ms")

        checks = [
            (
                "Valid Softmax Probability Output (sum ≈ 1.0)",
                active["all_softmax"],
                "All outputs sum to 1.0." if active["all_softmax"] else "Outputs do not sum to 1.0.",
            ),
            (
                "Input Sensitivity (not stuck on 1 class)",
                active["unique_classes"] >= 3,
                f"Predicted {active['unique_classes']} distinct classes across {len(samples)} test images.",
            ),
            (
                "Healthy Confidence Calibration (no extreme saturation)",
                active["saturated"] == 0,
                "No 99.9%+ saturation detected."
                if active["saturated"] == 0
                else f"{active['saturated']} synthetic images saturated >99.9%. Consider switching away from [0, 255].",
            ),
        ]

        st.markdown("##### Health Checks")
        for label, passed, detail in checks:
            icon = "✅" if passed else "⚠️"
            cls = "status-pass" if passed else "status-warn"
            st.markdown(f"{icon} <span class='{cls}'>{label}</span> — {detail}", unsafe_allow_html=True)

        st.markdown("##### Detailed Results by Normalization Mode")
        for mname, info in results_by_mode.items():
            badge = " (Selected)" if mname == selected_mode else ""
            with st.expander(
                f"{mname}{badge}  •  {info['unique_classes']} distinct classes  •  {info['saturated']} saturated",
                expanded=(mname == selected_mode),
            ):
                st.dataframe(pd.DataFrame(info["rows"]), use_container_width=True, hide_index=True)

        if results_by_mode["[0, 255] (Raw uint8)"]["saturated"] > 0:
            st.warning(
                "**Key Finding:** `[0, 255]` raw pixel inputs saturate predictions to 100.0% on most images. "
                "This confirms the SavedModel does **not** include an internal `Rescaling` layer, so "
                "use **`[-1, 1]`** or **`[0, 1]`** depending on how you trained it."
            )
