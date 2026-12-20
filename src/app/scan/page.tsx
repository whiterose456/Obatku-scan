'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
const NUM_CLASSES = 7;
const LABELS_STORAGE_KEY = 'obatku_mobilenetv3_labels_v1';

type NormalizationMode = 'minus1_1' | 'zero_1' | 'raw_255';

interface HealthResponse {
  status: string;
  modelDir: string;
  inputKey: string;
  outputKey: string;
  inputSize: number[];
  numClasses: number;
  tfVersion: string;
}

interface ComparisonEntry {
  modeLabel: string;
  topIndex: number;
  topConfidence: number;
  latencyMs: number;
}

interface PredictResponse {
  mode: NormalizationMode;
  modeLabel: string;
  probabilities: number[];
  rawSum: number;
  alreadySoftmax: boolean;
  topIndex: number;
  topConfidence: number;
  margin: number;
  latencyMs: number;
  imageInfo: {
    name: string;
    width: number;
    height: number;
    mode: string;
  };
  comparison: Record<NormalizationMode, ComparisonEntry>;
}

interface SelfTestRow {
  testImage: string;
  topIndex: number;
  confidence: number;
  probSum: number;
  latencyMs: number;
}

interface SelfTestModeResult {
  modeLabel: string;
  rows: SelfTestRow[];
  uniqueClasses: number;
  totalSamples: number;
  allSoftmax: boolean;
  saturated: number;
  avgLatencyMs: number;
}

interface SelfTestResponse {
  activeMode: NormalizationMode;
  numClasses: number;
  resultsByMode: Record<NormalizationMode, SelfTestModeResult>;
}

interface BatchItem {
  fileName: string;
  previewUrl: string;
  result: PredictResponse;
}

const MODE_OPTIONS: { value: NormalizationMode; label: string; hint: string }[] = [
  {
    value: 'minus1_1',
    label: '[-1, 1] (MobileNetV3 standard)',
    hint: 'Recommended — no saturation detected',
  },
  {
    value: 'zero_1',
    label: '[0, 1] (Normalized)',
    hint: 'Standard Keras rescaling',
  },
  {
    value: 'raw_255',
    label: '[0, 255] (Raw uint8)',
    hint: 'Saturates on this SavedModel',
  },
];

const SYNTHETIC_SAMPLES = [
  'Mock Blister Pack',
  'Solid Red',
  'Solid Green',
  'Solid Blue',
  'Solid White',
  'Solid Black',
  'Grayscale Gradient',
] as const;

const DEFAULT_LABELS = Array.from({ length: NUM_CLASSES }, (_, i) => `Class ${i}`);

function generateSyntheticBlob(name: string): Promise<{ blob: Blob; dataUrl: string }> {
  return new Promise((resolve, reject) => {
    const size = 224;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      reject(new Error('Canvas context unavailable'));
      return;
    }

    if (name === 'Solid Red') {
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(0, 0, size, size);
    } else if (name === 'Solid Green') {
      ctx.fillStyle = '#22c55e';
      ctx.fillRect(0, 0, size, size);
    } else if (name === 'Solid Blue') {
      ctx.fillStyle = '#3b82f6';
      ctx.fillRect(0, 0, size, size);
    } else if (name === 'Solid White') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
    } else if (name === 'Solid Black') {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, size, size);
    } else if (name === 'Grayscale Gradient') {
      const grad = ctx.createLinearGradient(0, 0, size, 0);
      grad.addColorStop(0, '#000000');
      grad.addColorStop(1, '#ffffff');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
    } else {
      // Mock Blister Pack
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#f8fafc';
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(24, 34, 176, 156, 18);
      ctx.fill();
      ctx.stroke();

      for (const cx of [66, 112, 158]) {
        for (const cy of [80, 142]) {
          ctx.fillStyle = '#ef4444';
          ctx.strokeStyle = '#b91c1c';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(cx, cy, 18, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    const dataUrl = canvas.toDataURL('image/png');
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Failed to create image blob'));
        return;
      }
      resolve({ blob, dataUrl });
    }, 'image/png');
  });
}

export default function ScanPage() {
  const [activeTab, setActiveTab] = useState<'scan' | 'batch' | 'selftest'>('scan');
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  const [mode, setMode] = useState<NormalizationMode>('minus1_1');
  const [threshold, setThreshold] = useState<number>(0.5);
  const [labelsText, setLabelsText] = useState<string>(DEFAULT_LABELS.join('\n'));

  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageName, setImageName] = useState<string>('');
  const [currentFile, setCurrentFile] = useState<File | null>(null);
  const [isPredicting, setIsPredicting] = useState(false);
  const [prediction, setPrediction] = useState<PredictResponse | null>(null);
  const [predictError, setPredictError] = useState<string | null>(null);
  const [showTech, setShowTech] = useState(false);

  const [batchItems, setBatchItems] = useState<BatchItem[]>([]);
  const [isBatchRunning, setIsBatchRunning] = useState(false);

  const [selfTest, setSelfTest] = useState<SelfTestResponse | null>(null);
  const [isSelfTesting, setIsSelfTesting] = useState(false);
  const [expandedMode, setExpandedMode] = useState<NormalizationMode>('minus1_1');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const parsedLabels = labelsText
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const classNames = parsedLabels.length === NUM_CLASSES ? parsedLabels : DEFAULT_LABELS;

  useEffect(() => {
    try {
      const saved = localStorage.getItem(LABELS_STORAGE_KEY);
      if (saved) setLabelsText(saved);
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetch(`${API_BASE}/health`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data: HealthResponse) => {
        if (active) {
          setHealth(data);
          setApiError(null);
        }
      })
      .catch((err) => {
        if (active) {
          setHealth(null);
          setApiError(
            `Inference API offline (${API_BASE}). Start it with: python api_server.py (${err.message})`
          );
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSaveLabels = (val: string) => {
    setLabelsText(val);
    try {
      localStorage.setItem(LABELS_STORAGE_KEY, val);
    } catch {
      // Ignore storage errors
    }
  };

  const runPredictOnFile = async (file: File, activeMode: NormalizationMode = mode) => {
    setIsPredicting(true);
    setPredictError(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('mode', activeMode);
      const res = await fetch(`${API_BASE}/predict`, {
        method: 'POST',
        body: formData,
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || `HTTP ${res.status}`);
      }
      const data: PredictResponse = await res.json();
      setPrediction(data);
    } catch (err) {
      setPredictError(err instanceof Error ? err.message : 'Prediction failed');
      setPrediction(null);
    } finally {
      setIsPredicting(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCurrentFile(file);
    setImageName(file.name);
    const url = URL.createObjectURL(file);
    setImageUrl(url);
    void runPredictOnFile(file, mode);
  };

  const handleSelectSample = async (sampleName: string) => {
    try {
      const { blob, dataUrl } = await generateSyntheticBlob(sampleName);
      const file = new File([blob], `${sampleName.toLowerCase().replace(/\s+/g, '_')}.png`, {
        type: 'image/png',
      });
      setCurrentFile(file);
      setImageName(`Synthetic: ${sampleName}`);
      setImageUrl(dataUrl);
      await runPredictOnFile(file, mode);
    } catch (err) {
      setPredictError(err instanceof Error ? err.message : 'Failed to generate sample');
    }
  };

  const handleModeChange = (nextMode: NormalizationMode) => {
    setMode(nextMode);
    setExpandedMode(nextMode);
    if (currentFile) {
      void runPredictOnFile(currentFile, nextMode);
    }
  };

  const handleBatchUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setIsBatchRunning(true);
    setPredictError(null);
    try {
      const items: BatchItem[] = [];
      for (const file of files) {
        const formData = new FormData();
        formData.append('file', file);
        formData.append('mode', mode);
        const res = await fetch(`${API_BASE}/predict`, {
          method: 'POST',
          body: formData,
        });
        if (!res.ok) throw new Error(`Failed on ${file.name}: HTTP ${res.status}`);
        const result: PredictResponse = await res.json();
        items.push({
          fileName: file.name,
          previewUrl: URL.createObjectURL(file),
          result,
        });
      }
      setBatchItems(items);
    } catch (err) {
      setPredictError(err instanceof Error ? err.message : 'Batch test failed');
    } finally {
      setIsBatchRunning(false);
    }
  };

  const handleRunSelfTest = async () => {
    setIsSelfTesting(true);
    setPredictError(null);
    try {
      const res = await fetch(`${API_BASE}/selftest?mode=${mode}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: SelfTestResponse = await res.json();
      setSelfTest(data);
      setExpandedMode(mode);
    } catch (err) {
      setPredictError(err instanceof Error ? err.message : 'Self-test failed');
    } finally {
      setIsSelfTesting(false);
    }
  };

  const rankedIndices = prediction
    ? prediction.probabilities
        .map((prob, idx) => ({ prob, idx }))
        .sort((a, b) => b.prob - a.prob)
    : [];

  const isLowConf = prediction ? prediction.topConfidence < threshold : false;
  const activeSelfTest = selfTest?.resultsByMode[mode];

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Header */}
      <header className="w-full py-4 px-6 border-b border-slate-200 bg-white/90 backdrop-blur-sm sticky top-0 z-50">
        <div className="max-w-7xl mx-auto flex flex-wrap justify-between items-center gap-4">
          <Link href="/" className="flex items-center gap-3">
            <div className="w-10 h-10 bg-teal-600 rounded-xl flex items-center justify-center shadow-sm">
              <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"
                />
              </svg>
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-900 leading-tight">ObatKu SafeScan</h1>
              <p className="text-xs text-slate-500">MobileNetV3 Web Demo</p>
            </div>
          </Link>

          <nav className="flex items-center gap-5">
            <Link href="/" className="text-sm text-slate-600 hover:text-teal-700 transition-colors">
              Home
            </Link>
            <Link href="/scan" className="text-sm text-teal-700 font-semibold">
              Scan Medicine
            </Link>
            <Link href="/profile" className="text-sm text-slate-600 hover:text-teal-700 transition-colors">
              My Profile
            </Link>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
                health
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  : 'bg-rose-50 text-rose-700 border border-rose-200'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  health ? 'bg-emerald-500 animate-pulse' : 'bg-rose-500'
                }`}
              />
              {health ? `Model Online (TF ${health.tfVersion})` : 'Model Offline'}
            </span>
          </nav>
        </div>
      </header>

      <main className="flex-1 max-w-7xl mx-auto w-full px-6 py-8">
        {/* Hero Banner */}
        <section className="rounded-2xl bg-gradient-to-br from-teal-700 via-teal-600 to-emerald-500 text-white p-7 mb-7 shadow-lg shadow-teal-900/10">
          <h2 className="text-2xl md:text-3xl font-bold tracking-tight mb-2">
            MobileNetV3 Medicine Recognition Demo
          </h2>
          <p className="text-teal-50/95 text-sm md:text-base max-w-3xl">
            Real-time web frontend connected to your TensorFlow SavedModel for single-image classification,
            batch testing, normalization comparison, and automated model health diagnostics.
          </p>
          <div className="flex flex-wrap gap-2 mt-4">
            <span className="text-xs font-semibold bg-white/15 border border-white/25 rounded-full px-3 py-1">
              TensorFlow SavedModel
            </span>
            <span className="text-xs font-semibold bg-white/15 border border-white/25 rounded-full px-3 py-1">
              Input: 224 × 224 RGB
            </span>
            <span className="text-xs font-semibold bg-white/15 border border-white/25 rounded-full px-3 py-1">
              Output: 7 Classes (Softmax)
            </span>
            <span className="text-xs font-semibold bg-white/15 border border-white/25 rounded-full px-3 py-1">
              FastAPI + Next.js
            </span>
          </div>
        </section>

        {apiError && (
          <div className="mb-6 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            {apiError}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Sidebar Settings */}
          <aside className="lg:col-span-3 bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-5">
            <div>
              <h3 className="text-sm font-bold text-slate-900 mb-3">Inference Settings</h3>
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">
                Pixel Normalization
              </label>
              <select
                value={mode}
                onChange={(e) => handleModeChange(e.target.value as NormalizationMode)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500"
              >
                {MODE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="text-xs text-slate-500 mt-1.5">
                {MODE_OPTIONS.find((o) => o.value === mode)?.hint}
              </p>
            </div>

            <div>
              <div className="flex justify-between items-center mb-1.5">
                <label className="text-xs font-semibold text-slate-600">
                  Confidence Threshold
                </label>
                <span className="text-xs font-bold text-teal-700">
                  {Math.round(threshold * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.1}
                max={0.95}
                step={0.05}
                value={threshold}
                onChange={(e) => setThreshold(parseFloat(e.target.value))}
                className="w-full accent-teal-600"
              />
            </div>

            <div className="border-t border-slate-200 pt-4">
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Class Labels (7 total)
              </label>
              <p className="text-[11px] text-slate-500 mb-2">
                One label per line. Saved automatically in your browser.
              </p>
              <textarea
                value={labelsText}
                onChange={(e) => handleSaveLabels(e.target.value)}
                rows={7}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
              {parsedLabels.length !== NUM_CLASSES && (
                <p className="text-xs text-amber-700 mt-1">
                  Expected {NUM_CLASSES} labels, got {parsedLabels.length}. Using defaults.
                </p>
              )}
            </div>

            {health && (
              <div className="border-t border-slate-200 pt-4">
                <h4 className="text-xs font-semibold text-slate-600 mb-2">Model Metadata</h4>
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-[11px] font-mono text-slate-700 space-y-1">
                  <div>dir: {health.modelDir}</div>
                  <div>input: {health.inputKey}</div>
                  <div>shape: (1, 224, 224, 3)</div>
                  <div>output: {health.outputKey} → (1, {health.numClasses})</div>
                </div>
              </div>
            )}
          </aside>

          {/* Main Workspace */}
          <section className="lg:col-span-9 space-y-5">
            {/* Tabs */}
            <div className="inline-flex rounded-xl bg-white border border-slate-200 p-1 shadow-sm">
              {[
                { id: 'scan', label: 'Scan & Classify' },
                { id: 'batch', label: 'Batch Test' },
                { id: 'selftest', label: 'Model Self-Test' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id as 'scan' | 'batch' | 'selftest')}
                  className={`px-4 py-2 rounded-lg text-sm font-semibold transition-all cursor-pointer ${
                    activeTab === t.id
                      ? 'bg-teal-600 text-white shadow-sm'
                      : 'text-slate-600 hover:text-teal-700 hover:bg-slate-50'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {predictError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
                {predictError}
              </div>
            )}

            {/* TAB 1: SCAN & CLASSIFY */}
            {activeTab === 'scan' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Input Panel */}
                <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
                  <h3 className="text-base font-bold text-slate-900">1. Choose Input Image</h3>

                  <div className="flex flex-wrap gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                    <input
                      ref={cameraInputRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-4 py-2 rounded-lg bg-teal-600 text-white text-sm font-semibold hover:bg-teal-700 transition-colors cursor-pointer"
                    >
                      Upload Photo
                    </button>
                    <button
                      type="button"
                      onClick={() => cameraInputRef.current?.click()}
                      className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-semibold hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      Use Camera
                    </button>
                  </div>

                  {/* Preview */}
                  {imageUrl ? (
                    <div className="space-y-2">
                      <div className="rounded-xl overflow-hidden border border-slate-200 bg-slate-100 aspect-square flex items-center justify-center">
                        <img
                          src={imageUrl}
                          alt={imageName || 'Selected medicine'}
                          className="w-full h-full object-contain"
                        />
                      </div>
                      <div className="flex flex-wrap gap-2 text-xs text-slate-600">
                        <span className="bg-slate-100 border border-slate-200 rounded-md px-2 py-0.5">
                          {imageName}
                        </span>
                        {prediction && (
                          <>
                            <span className="bg-slate-100 border border-slate-200 rounded-md px-2 py-0.5">
                              {prediction.imageInfo.width}×{prediction.imageInfo.height} px
                            </span>
                            <span className="bg-slate-100 border border-slate-200 rounded-md px-2 py-0.5">
                              Mode: {prediction.imageInfo.mode}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="w-full rounded-xl border-2 border-dashed border-slate-300 p-10 text-center hover:border-teal-500 hover:bg-teal-50/30 transition-colors cursor-pointer"
                    >
                      <p className="text-sm font-semibold text-slate-700 mb-1">
                        Click to upload a medicine photo
                      </p>
                      <p className="text-xs text-slate-500">PNG, JPG, JPEG, or WEBP</p>
                    </button>
                  )}

                  {/* Quick Synthetic Samples */}
                  <div className="pt-2 border-t border-slate-100">
                    <p className="text-xs font-semibold text-slate-600 mb-2">
                      Or try a quick synthetic test image:
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {SYNTHETIC_SAMPLES.map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => void handleSelectSample(s)}
                          className="text-xs px-2.5 py-1 rounded-full bg-slate-100 border border-slate-200 text-slate-700 hover:bg-teal-50 hover:border-teal-300 hover:text-teal-800 transition-colors cursor-pointer"
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Output Panel */}
                <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-5">
                  <h3 className="text-base font-bold text-slate-900">2. Prediction Results</h3>

                  {isPredicting && (
                    <div className="py-12 text-center space-y-3">
                      <div className="w-10 h-10 border-4 border-teal-200 border-t-teal-600 rounded-full animate-spin mx-auto" />
                      <p className="text-sm font-medium text-slate-600">
                        Running MobileNetV3 inference...
                      </p>
                    </div>
                  )}

                  {!isPredicting && !prediction && (
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-8 text-center text-sm text-slate-500">
                      Upload a photo or click one of the synthetic sample chips to classify.
                    </div>
                  )}

                  {!isPredicting && prediction && (
                    <>
                      {/* Prediction Card */}
                      <div
                        className={`rounded-xl p-5 border border-l-4 ${
                          isLowConf
                            ? 'bg-amber-50 border-amber-200 border-l-amber-500'
                            : 'bg-teal-50 border-teal-200 border-l-teal-600'
                        }`}
                      >
                        <p
                          className={`text-[11px] uppercase tracking-wider font-bold mb-1 ${
                            isLowConf ? 'text-amber-700' : 'text-teal-700'
                          }`}
                        >
                          {isLowConf
                            ? 'Low Confidence — Check Lighting or Labels'
                            : 'Top Prediction'}
                        </p>
                        <p
                          className={`text-2xl font-extrabold ${
                            isLowConf ? 'text-amber-950' : 'text-teal-950'
                          }`}
                        >
                          {classNames[prediction.topIndex]}
                        </p>
                        <p className="text-xs text-slate-600 mt-1.5">
                          Confidence: <strong>{(prediction.topConfidence * 100).toFixed(2)}%</strong>
                          {' • '}Margin vs #2: <strong>{(prediction.margin * 100).toFixed(2)}%</strong>
                          {' • '}Latency: <strong>{prediction.latencyMs.toFixed(1)} ms</strong>
                        </p>
                      </div>

                      {/* Metrics */}
                      <div className="grid grid-cols-3 gap-3">
                        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                          <p className="text-[11px] text-slate-500">Top-1 Conf</p>
                          <p className="text-lg font-bold text-slate-900">
                            {(prediction.topConfidence * 100).toFixed(1)}%
                          </p>
                        </div>
                        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                          <p className="text-[11px] text-slate-500">Margin</p>
                          <p className="text-lg font-bold text-slate-900">
                            {(prediction.margin * 100).toFixed(1)}%
                          </p>
                        </div>
                        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                          <p className="text-[11px] text-slate-500">Latency</p>
                          <p className="text-lg font-bold text-slate-900">
                            {Math.round(prediction.latencyMs)} ms
                          </p>
                        </div>
                      </div>

                      {/* Ranked Bars */}
                      <div className="space-y-2.5">
                        <p className="text-xs font-bold text-slate-700">
                          Class Probabilities (Ranked)
                        </p>
                        {rankedIndices.map((item, rank) => {
                          const pct = Math.max(0, Math.min(100, item.prob * 100));
                          return (
                            <div key={item.idx}>
                              <div className="flex justify-between text-xs font-semibold text-slate-700 mb-1">
                                <span>
                                  #{rank + 1} {classNames[item.idx]}
                                </span>
                                <span>{pct.toFixed(2)}%</span>
                              </div>
                              <div className="h-2.5 w-full rounded-full bg-slate-200 overflow-hidden">
                                <div
                                  className={`h-full rounded-full transition-all duration-300 ${
                                    rank === 0
                                      ? 'bg-gradient-to-r from-teal-600 to-emerald-400'
                                      : 'bg-slate-400'
                                  }`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {/* Expandable Normalization Check */}
                      <div className="border-t border-slate-200 pt-3">
                        <button
                          type="button"
                          onClick={() => setShowTech((v) => !v)}
                          className="text-xs font-semibold text-teal-700 hover:text-teal-800 cursor-pointer"
                        >
                          {showTech ? '▾' : '▸'} Technical Details & Normalization Comparison
                        </button>
                        {showTech && (
                          <div className="mt-3 space-y-2">
                            <p className="text-xs text-slate-600">
                              Output already softmax:{' '}
                              <code className="bg-slate-100 px-1.5 py-0.5 rounded">
                                {String(prediction.alreadySoftmax)}
                              </code>{' '}
                              (sum = {prediction.rawSum.toFixed(6)})
                            </p>
                            <div className="overflow-x-auto">
                              <table className="w-full text-xs border border-slate-200 rounded-lg overflow-hidden">
                                <thead className="bg-slate-50 text-slate-600">
                                  <tr>
                                    <th className="text-left px-3 py-2 font-semibold">Mode</th>
                                    <th className="text-left px-3 py-2 font-semibold">Top Class</th>
                                    <th className="text-right px-3 py-2 font-semibold">Conf</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-200">
                                  {(Object.keys(prediction.comparison) as NormalizationMode[]).map(
                                    (m) => {
                                      const c = prediction.comparison[m];
                                      return (
                                        <tr key={m}>
                                          <td className="px-3 py-2 text-slate-700">{c.modeLabel}</td>
                                          <td className="px-3 py-2 font-semibold text-slate-900">
                                            {classNames[c.topIndex]}
                                          </td>
                                          <td className="px-3 py-2 text-right text-slate-700">
                                            {(c.topConfidence * 100).toFixed(2)}%
                                          </td>
                                        </tr>
                                      );
                                    }
                                  )}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* TAB 2: BATCH TEST */}
            {activeTab === 'batch' && (
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-5">
                <div className="flex flex-wrap justify-between items-center gap-3">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">Batch Classification Test</h3>
                    <p className="text-xs text-slate-500">
                      Upload multiple images at once to compare predictions and latency.
                    </p>
                  </div>
                  <label className="px-4 py-2 rounded-lg bg-teal-600 text-white text-sm font-semibold hover:bg-teal-700 transition-colors cursor-pointer">
                    Select Multiple Images
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      multiple
                      onChange={handleBatchUpload}
                      className="hidden"
                    />
                  </label>
                </div>

                {isBatchRunning && (
                  <p className="text-sm text-teal-700 font-medium">Running batch inference...</p>
                )}

                {!isBatchRunning && batchItems.length === 0 && (
                  <div className="rounded-xl bg-slate-50 border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500">
                    Select two or more medicine photos to run a batch test.
                  </div>
                )}

                {batchItems.length > 0 && (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                      {batchItems.map((item, i) => (
                        <div
                          key={`${item.fileName}-${i}`}
                          className="rounded-xl border border-slate-200 overflow-hidden bg-slate-50"
                        >
                          <img
                            src={item.previewUrl}
                            alt={item.fileName}
                            className="w-full h-40 object-contain bg-white"
                          />
                          <div className="p-3 text-xs">
                            <p className="font-semibold text-slate-900 truncate">{item.fileName}</p>
                            <p className="text-teal-700 font-bold mt-0.5">
                              {classNames[item.result.topIndex]} (
                              {(item.result.topConfidence * 100).toFixed(1)}%)
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-xs border border-slate-200 rounded-lg overflow-hidden">
                        <thead className="bg-slate-50 text-slate-600">
                          <tr>
                            <th className="text-left px-3 py-2">File</th>
                            <th className="text-left px-3 py-2">Predicted Class</th>
                            <th className="text-right px-3 py-2">Confidence</th>
                            <th className="text-right px-3 py-2">Latency</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {batchItems.map((item, i) => (
                            <tr key={`${item.fileName}-row-${i}`}>
                              <td className="px-3 py-2">{item.fileName}</td>
                              <td className="px-3 py-2 font-semibold">
                                {classNames[item.result.topIndex]}
                              </td>
                              <td className="px-3 py-2 text-right">
                                {(item.result.topConfidence * 100).toFixed(2)}%
                              </td>
                              <td className="px-3 py-2 text-right">
                                {item.result.latencyMs.toFixed(1)} ms
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* TAB 3: MODEL SELF-TEST */}
            {activeTab === 'selftest' && (
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-5">
                <div className="flex flex-wrap justify-between items-center gap-3">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">
                      Automated Model Sanity & Responsiveness Test
                    </h3>
                    <p className="text-xs text-slate-500">
                      Verifies valid 7-class softmax outputs, input sensitivity, and checks
                      normalization saturation across all 3 modes.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRunSelfTest()}
                    disabled={isSelfTesting || !health}
                    className="px-4 py-2 rounded-lg bg-teal-600 text-white text-sm font-semibold hover:bg-teal-700 transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    {isSelfTesting ? 'Running Self-Test...' : 'Run Model Self-Test'}
                  </button>
                </div>

                {!selfTest && !isSelfTesting && (
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-8 text-center text-sm text-slate-500">
                    Click <strong>Run Model Self-Test</strong> to execute 7 synthetic test images
                    across all 3 normalization modes.
                  </div>
                )}

                {selfTest && activeSelfTest && (
                  <div className="space-y-5">
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4">
                        <p className="text-xs text-slate-500">Output Shape</p>
                        <p className="text-xl font-bold text-slate-900">(1, {selfTest.numClasses})</p>
                      </div>
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4">
                        <p className="text-xs text-slate-500">Distinct Classes</p>
                        <p className="text-xl font-bold text-slate-900">
                          {activeSelfTest.uniqueClasses} / {activeSelfTest.totalSamples}
                        </p>
                      </div>
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4">
                        <p className="text-xs text-slate-500">Saturated (&gt;99.9%)</p>
                        <p className="text-xl font-bold text-slate-900">
                          {activeSelfTest.saturated} / {activeSelfTest.totalSamples}
                        </p>
                      </div>
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4">
                        <p className="text-xs text-slate-500">Avg Latency</p>
                        <p className="text-xl font-bold text-slate-900">
                          {activeSelfTest.avgLatencyMs.toFixed(1)} ms
                        </p>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <h4 className="text-sm font-bold text-slate-900">Health Checks</h4>
                      <div
                        className={`rounded-lg px-4 py-2.5 text-sm border ${
                          activeSelfTest.allSoftmax
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-amber-50 border-amber-200 text-amber-800'
                        }`}
                      >
                        {activeSelfTest.allSoftmax ? 'PASS' : 'WARN'} — Valid Softmax Probability
                        Output (sum ≈ 1.0)
                      </div>
                      <div
                        className={`rounded-lg px-4 py-2.5 text-sm border ${
                          activeSelfTest.uniqueClasses >= 3
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-amber-50 border-amber-200 text-amber-800'
                        }`}
                      >
                        {activeSelfTest.uniqueClasses >= 3 ? 'PASS' : 'WARN'} — Input Sensitivity (
                        {activeSelfTest.uniqueClasses} distinct classes across{' '}
                        {activeSelfTest.totalSamples} test images)
                      </div>
                      <div
                        className={`rounded-lg px-4 py-2.5 text-sm border ${
                          activeSelfTest.saturated === 0
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-amber-50 border-amber-200 text-amber-800'
                        }`}
                      >
                        {activeSelfTest.saturated === 0 ? 'PASS' : 'WARN'} — Healthy Confidence
                        Calibration ({activeSelfTest.saturated} saturated images)
                      </div>
                    </div>

                    <div className="space-y-2">
                      <h4 className="text-sm font-bold text-slate-900">
                        Detailed Results by Normalization Mode
                      </h4>
                      {(Object.keys(selfTest.resultsByMode) as NormalizationMode[]).map((m) => {
                        const info = selfTest.resultsByMode[m];
                        const isOpen = expandedMode === m;
                        return (
                          <div
                            key={m}
                            className="border border-slate-200 rounded-xl overflow-hidden"
                          >
                            <button
                              type="button"
                              onClick={() => setExpandedMode(m)}
                              className="w-full px-4 py-3 bg-slate-50 flex justify-between items-center text-left text-xs font-semibold text-slate-800 cursor-pointer"
                            >
                              <span>
                                {isOpen ? '▾' : '▸'} {info.modeLabel}
                                {m === mode ? ' (Selected)' : ''}
                              </span>
                              <span className="text-slate-600">
                                {info.uniqueClasses} classes • {info.saturated} saturated •{' '}
                                {info.avgLatencyMs.toFixed(1)} ms avg
                              </span>
                            </button>
                            {isOpen && (
                              <div className="overflow-x-auto">
                                <table className="w-full text-xs">
                                  <thead className="bg-white border-y border-slate-200 text-slate-500">
                                    <tr>
                                      <th className="text-left px-4 py-2">Test Image</th>
                                      <th className="text-left px-4 py-2">Top Class</th>
                                      <th className="text-right px-4 py-2">Confidence</th>
                                      <th className="text-right px-4 py-2">Prob Sum</th>
                                      <th className="text-right px-4 py-2">Latency</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {info.rows.map((r) => (
                                      <tr key={r.testImage}>
                                        <td className="px-4 py-2 font-medium text-slate-800">
                                          {r.testImage}
                                        </td>
                                        <td className="px-4 py-2 font-semibold text-teal-700">
                                          {classNames[r.topIndex]}
                                        </td>
                                        <td className="px-4 py-2 text-right">
                                          {(r.confidence * 100).toFixed(2)}%
                                        </td>
                                        <td className="px-4 py-2 text-right">{r.probSum}</td>
                                        <td className="px-4 py-2 text-right">{r.latencyMs} ms</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {selfTest.resultsByMode.raw_255.saturated > 0 && (
                      <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-900">
                        <strong>Key Finding:</strong> <code>[0, 255]</code> raw pixel inputs
                        saturate predictions to 100.0% on most synthetic images. This confirms the
                        SavedModel does <strong>not</strong> have an internal{' '}
                        <code>Rescaling</code> layer, so use <code>[-1, 1]</code> or{' '}
                        <code>[0, 1]</code>.
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
