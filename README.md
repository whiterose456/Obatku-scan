# ObatKu SafeScan 💊

ObatKu SafeScan is an educational prototype for identifying selected medicine-package images using a trained image-classification model. The project combines a MobileNetV3 TensorFlow model with a web interface and local inference tools.

The current model demo supports **seven classification labels**:

- Antangin
- Betadine
- Decolsin
- Konidin
- Panadol
- Promag
- VitaminC

> **Important:** This is an image-classification prototype, not a medical diagnostic or medicine-safety system. A predicted label or confidence score does not confirm a medicine's authenticity, suitability, dosage, interactions, or expiry status. Always check the original packaging and consult a pharmacist or doctor when needed.

## Current capabilities

- Upload a medicine-package image and run image classification.
- Resize images to **224 × 224 RGB** before inference.
- Display the top predicted class, class probabilities, confidence margin, and inference latency.
- Compare supported input-normalization modes.
- Run batch image inference.
- Run a synthetic-input self-test to inspect model responsiveness and output behavior.
- Use either the Streamlit demo or the Next.js interface connected to the FastAPI inference server.

The seven labels are the intended class order used by the current training/inference workflow. Keep the label list in the interface aligned with the model's output-index order. The Streamlit and Next.js interfaces currently allow labels to be configured; do not assume generic labels such as `Class 0` are meaningful medicine names.

## Project structure

```text
Obatku-scan/
├── app.py                       # Streamlit model demo and testbench
├── api_server.py                # FastAPI inference API
├── mobilenetv3_saved_model/     # TensorFlow SavedModel used for inference
├── src/
│   └── app/
│       ├── page.tsx             # Next.js landing page
│       ├── scan/page.tsx        # Scan, batch, and self-test interface
│       └── profile/page.tsx     # Health-profile UI prototype
├── public/
│   └── model/
│       └── model-metadata.json  # Legacy metadata; not the source of truth for current model labels
├── package.json                 # Next.js dependencies and scripts
└── README.md
```

## Technology stack

| Component | Technology |
|---|---|
| Image classification | TensorFlow / Keras, MobileNetV3 |
| Model format | TensorFlow SavedModel |
| Image processing | Pillow, NumPy |
| Local model testbench | Streamlit |
| Inference API | FastAPI, Uvicorn |
| Web interface | Next.js, React, TypeScript |
| Styling | Tailwind CSS |

## Requirements

- Python 3.10 or a TensorFlow-supported Python version for your environment.
- Node.js **20.9 or newer** for the Next.js application.
- The model directory `mobilenetv3_saved_model/` from this repository.

## Run the Streamlit demo

This is the most direct way to demonstrate the model locally. It loads the SavedModel directly and does not require the FastAPI server or the Next.js frontend.

1. Clone the repository:

   ```bash
   git clone https://github.com/whiterose456/Obatku-scan.git
   cd Obatku-scan
   ```

2. Create and activate a virtual environment (recommended):

   **Windows PowerShell**
   ```powershell
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   ```

   **macOS / Linux**
   ```bash
   python -m venv .venv
   source .venv/bin/activate
   ```

3. Install the Python packages:

   ```bash
   pip install tensorflow numpy pandas pillow streamlit
   ```

4. Start the application:

   ```bash
   streamlit run app.py
   ```

5. Open the local URL printed by Streamlit (usually [http://localhost:8501](http://localhost:8501)).

In the Streamlit sidebar, set the seven class labels in the model's output order:

```text
Antangin
Betadine
Decolsin
Konidin
Panadol
Promag
VitaminC
```

Use the **[-1, 1]** normalization mode as the default. This matches the preprocessing used in the current MobileNetV3 training/inference workflow.

## Run the Next.js interface with the FastAPI model server

The Next.js scan page sends images to the FastAPI backend. Both processes must be running for live inference.

### 1. Install Python API dependencies

Activate your Python virtual environment, then run:

```bash
pip install tensorflow numpy pillow fastapi uvicorn python-multipart
```

### 2. Start the inference API

From the repository root:

```bash
python api_server.py
```

The API runs at [http://127.0.0.1:8000](http://127.0.0.1:8000).

Check that the model has loaded by opening:

- [http://127.0.0.1:8000/health](http://127.0.0.1:8000/health)
- [http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs)

### 3. Start the Next.js frontend

Open a second terminal in the repository root:

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

The scan page defaults to `http://127.0.0.1:8000` for its API. If your backend runs elsewhere, set `NEXT_PUBLIC_API_URL` before starting/building the frontend, for example:

**Windows PowerShell**
```powershell
$env:NEXT_PUBLIC_API_URL="http://127.0.0.1:8000"
npm run dev
```

**macOS / Linux**
```bash
NEXT_PUBLIC_API_URL=http://127.0.0.1:8000 npm run dev
```

In the scan page's class-label settings, use the same seven-label order listed above. The frontend stores the configured labels in browser local storage.

> **Deployment note:** A browser visiting a Vercel-hosted frontend cannot use `127.0.0.1` to reach your development computer. For a public deployment, the FastAPI service must be deployed to a reachable HTTPS endpoint and `NEXT_PUBLIC_API_URL` must point to that endpoint. The local Streamlit workflow is suitable for an offline/local presentation.

## Inference pipeline

1. The user uploads an image.
2. The image is converted to RGB and resized to 224 × 224 pixels.
3. Pixel values are normalized. The default `minus1_1` mode applies:

   ```python
   image = (image / 127.5) - 1.0
   ```

4. The TensorFlow SavedModel performs inference.
5. The application interprets the model output as class probabilities (applying softmax when needed).
6. The interface displays the highest-ranked class and related diagnostic information.

## Available API endpoints

| Method | Endpoint | Description |
|---|---|---|
| GET | `/health` | Reports model/API loading status and input/output information. |
| POST | `/predict` | Accepts an image file and returns the prediction, probabilities, and normalization comparison. |
| GET | `/selftest` | Runs synthetic-input diagnostics across normalization modes. |

Interactive API documentation is available at [http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs) while the local API is running.

## Understanding the self-test

The self-test uses generated synthetic images (such as solid colors and a mock blister pack) to check that the model responds and returns structurally valid outputs. **It is not an accuracy test and does not demonstrate that the model correctly recognizes real medicines.**

For a meaningful model evaluation, use a separate held-out set of real medicine-package images with ground-truth labels. Report metrics such as accuracy, per-class precision/recall, and a confusion matrix only after running that evaluation.

## Current scope and limitations

- The current classifier is configured for seven classes, not a general-purpose medicine detector.
- Predictions depend on image quality and similarity to the training data.
- Confidence is the model's score for a class; it is not a calibrated measure of medical certainty.
- The Streamlit and FastAPI paths perform image classification. They do not, by themselves, provide verified OCR expiry-date extraction, BPOM verification, drug-interaction checking, or clinical safety recommendations.
- The health-profile page is currently a UI prototype; its form is not connected to a validated medicine-interaction engine.
- The repository includes older/legacy metadata referring to MobileNetV2 and a different class list. The current inference code loads `mobilenetv3_saved_model/`; use the current model and its training label order rather than relying on that legacy metadata.

## Development commands

Frontend:

```bash
npm run dev
npm run build
npm run lint
```

Streamlit model demo:

```bash
streamlit run app.py
```

FastAPI model server:

```bash
python api_server.py
```

## Disclaimer

ObatKu SafeScan is developed for educational and demonstration purposes. It must not be used as the sole basis for taking, avoiding, or selecting medication. Always read the medicine packaging and official product information, and consult a qualified healthcare professional for medical decisions.
