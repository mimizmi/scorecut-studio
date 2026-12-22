import React, { useState } from "react";
import {
  AlertTriangle,
  AudioLines,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  FileCode2,
  Image as ImageIcon,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { useStudioStore } from "../store/useStudioStore";
import type { OmrResult, ScoreDocument } from "../types/project";

interface ImportModalProps {
  open: boolean;
  onClose: () => void;
}

type ImportTab = "omr" | "digital" | "audio-transcribe";

const STORAGE_KEY_AI = "scorecut_ai_vision_cfg_v2";
const STORAGE_KEY_AI_LEGACY = "scorecut_ai_vision_cfg_v1";

type AiProvider = "openai" | "deepseek" | "gemini";

interface AiAdvancedSettings {
  thinkingMode: "disabled" | "auto" | "enabled";
  jsonMode: boolean;
  maxTokens: number;
  temperature: number;
  imageMaxWidth: number;
  imageQuality: number;
  imageDetail: "high" | "auto" | "low";
  maxPages: number;
  timeoutSec: number;
  maxRetries: number;
  compactOutput: boolean;
  autoRepairJson: boolean;
  customHint: string;
}

const DEFAULT_ADVANCED: AiAdvancedSettings = {
  thinkingMode: "disabled",
  jsonMode: true,
  maxTokens: 16384,
  temperature: 0,
  imageMaxWidth: 2200,
  imageQuality: 92,
  imageDetail: "high",
  maxPages: 6,
  timeoutSec: 180,
  maxRetries: 2,
  compactOutput: true,
  autoRepairJson: true,
  customHint: "",
};

interface SavedAiConfig {
  provider: AiProvider;
  baseUrl: string;
  model: string;
  apiKey: string;
  advanced: AiAdvancedSettings;
}

const AI_PROVIDER_PRESETS: Record<AiProvider, { baseUrl: string; model: string; hint: string }> = {
  deepseek: {
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-flash",
    hint: "推荐使用 DeepSeek 视觉模型 deepseek-flash（已默认开启强制 JSON + 关闭思考 + 紧凑输出），也兼容硅基流动 / 本地 Ollama 的 DeepSeek-VL2",
  },
  openai: {
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o",
    hint: "兼容 OpenAI / Qwen-VL / OpenRouter / 本地 Ollama 等标准 /chat/completions 视觉接口",
  },
  gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-2.5-flash",
    hint: "Google Gemini 原生多模态接口，支持复杂钢琴谱与简谱图片识别",
  },
};

function loadSavedAiConfig(): SavedAiConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_AI);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        provider: parsed.provider ?? "deepseek",
        baseUrl: parsed.baseUrl ?? AI_PROVIDER_PRESETS.deepseek.baseUrl,
        model: parsed.model ?? AI_PROVIDER_PRESETS.deepseek.model,
        apiKey: parsed.apiKey ?? "",
        advanced: { ...DEFAULT_ADVANCED, ...(parsed.advanced ?? {}) },
      };
    }
    const legacy = localStorage.getItem(STORAGE_KEY_AI_LEGACY);
    if (legacy) {
      const p = JSON.parse(legacy);
      return {
        provider: p.provider ?? "deepseek",
        baseUrl: p.baseUrl ?? AI_PROVIDER_PRESETS.deepseek.baseUrl,
        model: p.model === "deepseek-chat" ? "deepseek-flash" : (p.model ?? AI_PROVIDER_PRESETS.deepseek.model),
        apiKey: p.apiKey ?? "",
        advanced: { ...DEFAULT_ADVANCED },
      };
    }
  } catch {
    // ignore
  }
  return {
    provider: "deepseek",
    baseUrl: AI_PROVIDER_PRESETS.deepseek.baseUrl,
    model: AI_PROVIDER_PRESETS.deepseek.model,
    apiKey: "",
    advanced: { ...DEFAULT_ADVANCED },
  };
}

export const ImportModal: React.FC<ImportModalProps> = ({ open, onClose }) => {
  const project = useStudioStore((s) => s.project);
  const replaceScore = useStudioStore((s) => s.replaceScore);
  const setReferenceImages = useStudioStore((s) => s.setReferenceImages);
  const setShowRefOverlay = useStudioStore((s) => s.setShowRefOverlay);
  const addAudioTrack = useStudioStore((s) => s.addAudioTrack);
  const showToast = useStudioStore((s) => s.showToast);

  const [tab, setTab] = useState<ImportTab>("omr");
  const [omrMode, setOmrMode] = useState<"local" | "ai-vision">("local");
  const [aiCfg, setAiCfg] = useState<SavedAiConfig>(loadSavedAiConfig);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [omrResult, setOmrResult] = useState<OmrResult | null>(null);
  const [abcText, setAbcText] = useState(
    `X:1\nT:小星星 (Twinkle Twinkle)\nM:4/4\nL:1/4\nQ:1/4=108\nK:C\n"C"C C "F"G G | "F"A A "C"G2 | "F"F F "C"E E | "G7"D D "C"C2 |]`
  );

  if (!open || !project) return null;

  const persistAiCfg = (patch: Partial<SavedAiConfig>) => {
    const next: SavedAiConfig = {
      ...aiCfg,
      ...patch,
      advanced: patch.advanced ? { ...aiCfg.advanced, ...patch.advanced } : aiCfg.advanced,
    };
    setAiCfg(next);
    try {
      localStorage.setItem(STORAGE_KEY_AI, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const persistAdvanced = (patch: Partial<AiAdvancedSettings>) => {
    persistAiCfg({ advanced: { ...aiCfg.advanced, ...patch } });
  };

  const handleOmrFile = async (file: File) => {
    setBusy(true);
    setErrorMsg(null);
    setOmrResult(null);
    try {
      const res = await api.importOmr(project.id, file, {
        mode: omrMode,
        provider: aiCfg.provider,
        apiKey: aiCfg.apiKey,
        baseUrl: aiCfg.baseUrl,
        model: aiCfg.model,
        options: omrMode === "ai-vision" ? (aiCfg.advanced as unknown as Record<string, unknown>) : undefined,
      });
      setOmrResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDigitalFile = async (file: File) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await api.importDigitalScore(project.id, file);
      setReferenceImages([]);
      setShowRefOverlay(false);
      replaceScore(res.score, `已成功导入 ${res.source.toUpperCase()} 曲谱「${res.score.title}」`);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImportAbcText = async () => {
    const blob = new Blob([abcText], { type: "text/plain" });
    const file = new File([blob], "pasted.abc", { type: "text/plain" });
    await handleDigitalFile(file);
  };

  const handleAudioTranscribeNew = async (file: File) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const track = await api.uploadAudio(project.id, file);
      addAudioTrack(track);
      const res = await api.transcribeAudio(
        project.id,
        track.id,
        project.score.defaultTimeSignature.beats
      );
      replaceScore(res.score, `已从音频「${track.name}」自动扒谱并对齐时间轴！`);
      setReferenceImages([]);
      setShowRefOverlay(false);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleTranscribeExisting = async (trackId: string, trackName: string) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await api.transcribeAudio(
        project.id,
        trackId,
        project.score.defaultTimeSignature.beats
      );
      replaceScore(res.score, `已从音轨「${trackName}」自动生成同步乐谱！`);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const applyScore = (score: ScoreDocument) => {
    const imgs = omrResult?.previewImages ?? [];
    setReferenceImages(imgs);
    if (imgs.length > 0) setShowRefOverlay(true);
    replaceScore(score, `已应用识别结果「${score.title}」（${score.measures.length} 小节）`);
    showToast(
      imgs.length > 0
        ? "已开启「对照原谱」分屏，可直接用下方快捷盘或右键核对修改音符与反复记号"
        : "提示：可直接在谱面上点击修改任意音高、时值、和弦或反复记号",
      "info"
    );
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-3xl bg-[#151924] border border-[#2a3145] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[#232938] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-blue-400" />
            <h2 className="text-sm font-semibold text-zinc-100">上传与自动识别曲谱</h2>
          </div>
          <button onClick={onClose} className="p-1 rounded text-zinc-400 hover:text-white hover:bg-[#22283a]">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="grid grid-cols-3 border-b border-[#232938] bg-[#10131c]">
          {(
            [
              { id: "omr", label: "图片 / PDF 识谱 (OMR)", Icon: ImageIcon },
              { id: "digital", label: "数字乐谱 (XML/MIDI/ABC)", Icon: FileCode2 },
              { id: "audio-transcribe", label: "音频自动旋律扒谱", Icon: AudioLines },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              onClick={() => {
                setTab(id);
                setErrorMsg(null);
              }}
              className={`py-2.5 text-xs font-medium flex items-center justify-center gap-1.5 border-b-2 transition ${
                tab === id
                  ? "border-blue-500 text-blue-300 bg-[#151a27]"
                  : "border-transparent text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {errorMsg && (
            <div className="p-3 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <span>{errorMsg}</span>
            </div>
          )}

          {tab === "omr" && (
            <>
              {/* Engine Selector */}
              <div className="grid grid-cols-2 gap-3">
                <button
                  onClick={() => setOmrMode("local")}
                  className={`p-3 rounded-lg border text-left transition ${
                    omrMode === "local"
                      ? "bg-blue-600/15 border-blue-500 text-white"
                      : "bg-[#10141e] border-[#242b3d] text-zinc-300 hover:border-[#37415e]"
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Cpu className="w-4 h-4 text-emerald-400" />
                    本地离线视觉识谱
                  </div>
                  <div className="text-[11px] text-zinc-400 mt-1">
                    零 API 依赖，自动检测五线谱谱行、小节线与音符，适合印刷体五线谱图片与 PDF。
                  </div>
                </button>
                <button
                  onClick={() => setOmrMode("ai-vision")}
                  className={`p-3 rounded-lg border text-left transition ${
                    omrMode === "ai-vision"
                      ? "bg-blue-600/15 border-blue-500 text-white"
                      : "bg-[#10141e] border-[#242b3d] text-zinc-300 hover:border-[#37415e]"
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Sparkles className="w-4 h-4 text-amber-400" />
                    AI 多模态高精度识谱（可选）
                  </div>
                  <div className="text-[11px] text-zinc-400 mt-1">
                    支持复杂钢琴大谱表、简谱图片、前奏/反复/跨小节1·2房子/倚音提取，并保留原谱对照核对（支持 DeepSeek / OpenAI / Gemini / 本地 Ollama）。
                  </div>
                </button>
              </div>

              {/* AI Config Panel */}
              {omrMode === "ai-vision" && (
                <div className="p-3.5 rounded-lg bg-[#10141e] border border-[#252c3f] space-y-2.5">
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[10px] text-zinc-400 mb-1">接口协议</label>
                      <select
                        value={aiCfg.provider}
                        onChange={(e) => {
                          const p = e.target.value as AiProvider;
                          const preset = AI_PROVIDER_PRESETS[p];
                          persistAiCfg({
                            provider: p,
                            baseUrl: preset.baseUrl,
                            model: preset.model,
                          });
                        }}
                        className="w-full bg-[#0b0e15] border border-[#2a3145] rounded px-2 py-1 text-zinc-100"
                      >
                        <option value="deepseek">DeepSeek</option>
                        <option value="openai">OpenAI 兼容接口</option>
                        <option value="gemini">Google Gemini API</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] text-zinc-400 mb-1">视觉模型名称</label>
                      <input
                        type="text"
                        value={aiCfg.model}
                        onChange={(e) => persistAiCfg({ model: e.target.value })}
                        placeholder="deepseek-chat / deepseek-vl2 / gpt-4o"
                        className="w-full bg-[#0b0e15] border border-[#2a3145] rounded px-2 py-1 text-zinc-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-zinc-400 mb-1">API Key (仅存本地浏览器)</label>
                      <input
                        type="password"
                        value={aiCfg.apiKey}
                        onChange={(e) => persistAiCfg({ apiKey: e.target.value })}
                        placeholder="sk-... / AIza..."
                        className="w-full bg-[#0b0e15] border border-[#2a3145] rounded px-2 py-1 text-zinc-100"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] text-zinc-400 mb-1">Base URL</label>
                    <input
                      type="text"
                      value={aiCfg.baseUrl}
                      onChange={(e) => persistAiCfg({ baseUrl: e.target.value })}
                      className="w-full bg-[#0b0e15] border border-[#2a3145] rounded px-2 py-1 text-zinc-300 font-mono text-[11px]"
                    />
                  </div>
                  <div className="text-[10px] text-zinc-500">
                    {AI_PROVIDER_PRESETS[aiCfg.provider]?.hint}
                  </div>

                  {/* Collapsible Advanced Settings */}
                  <div className="pt-1 border-t border-[#22293b]">
                    <div className="flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => setShowAdvanced((v) => !v)}
                        className="flex items-center gap-1.5 text-[11px] font-medium text-blue-300 hover:text-blue-200 transition"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                        高级设置（提高识别容错率）
                        {showAdvanced ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                      {showAdvanced && (
                        <button
                          type="button"
                          onClick={() => persistAiCfg({ advanced: { ...DEFAULT_ADVANCED } })}
                          className="flex items-center gap-1 text-[10px] text-zinc-400 hover:text-zinc-200"
                        >
                          <RotateCcw className="w-3 h-3" />
                          恢复推荐
                        </button>
                      )}
                    </div>

                    {showAdvanced && (
                      <div className="mt-2.5 p-3 rounded-md bg-[#0b0e15] border border-[#22293b] space-y-3">
                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <label className="block text-[10px] text-zinc-400 mb-1">思考模式 (DeepSeek)</label>
                            <select
                              value={aiCfg.advanced.thinkingMode}
                              onChange={(e) =>
                                persistAdvanced({
                                  thinkingMode: e.target.value as AiAdvancedSettings["thinkingMode"],
                                })
                              }
                              className="w-full bg-[#121622] border border-[#2a3145] rounded px-2 py-1 text-[11px] text-zinc-200"
                            >
                              <option value="disabled">关闭 (推荐·防截断)</option>
                              <option value="auto">由模型决定</option>
                              <option value="enabled">开启 (需高 token)</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] text-zinc-400 mb-1">最大输出 Token</label>
                            <select
                              value={aiCfg.advanced.maxTokens}
                              onChange={(e) => persistAdvanced({ maxTokens: Number(e.target.value) })}
                              className="w-full bg-[#121622] border border-[#2a3145] rounded px-2 py-1 text-[11px] text-zinc-200 font-mono"
                            >
                              <option value={8192}>8192</option>
                              <option value={16384}>16384 (推荐)</option>
                              <option value={32768}>32768</option>
                              <option value={65536}>65536</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] text-zinc-400 mb-1">
                              采样温度 ({aiCfg.advanced.temperature.toFixed(2)})
                            </label>
                            <input
                              type="range"
                              min={0}
                              max={0.5}
                              step={0.05}
                              value={aiCfg.advanced.temperature}
                              onChange={(e) => persistAdvanced({ temperature: Number(e.target.value) })}
                              className="w-full mt-1.5"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <label className="block text-[10px] text-zinc-400 mb-1">图片最大宽度</label>
                            <select
                              value={aiCfg.advanced.imageMaxWidth}
                              onChange={(e) => persistAdvanced({ imageMaxWidth: Number(e.target.value) })}
                              className="w-full bg-[#121622] border border-[#2a3145] rounded px-2 py-1 text-[11px] text-zinc-200 font-mono"
                            >
                              <option value={1400}>1400 px (快)</option>
                              <option value={1800}>1800 px</option>
                              <option value={2200}>2200 px (推荐)</option>
                              <option value={2800}>2800 px (超清)</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] text-zinc-400 mb-1">JPEG 压缩质量</label>
                            <select
                              value={aiCfg.advanced.imageQuality}
                              onChange={(e) => persistAdvanced({ imageQuality: Number(e.target.value) })}
                              className="w-full bg-[#121622] border border-[#2a3145] rounded px-2 py-1 text-[11px] text-zinc-200 font-mono"
                            >
                              <option value={75}>75 (省流量)</option>
                              <option value={85}>85</option>
                              <option value={92}>92 (推荐)</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] text-zinc-400 mb-1">图片识别细节</label>
                            <select
                              value={aiCfg.advanced.imageDetail}
                              onChange={(e) =>
                                persistAdvanced({
                                  imageDetail: e.target.value as AiAdvancedSettings["imageDetail"],
                                })
                              }
                              className="w-full bg-[#121622] border border-[#2a3145] rounded px-2 py-1 text-[11px] text-zinc-200"
                            >
                              <option value="high">high (推荐·看清倚音)</option>
                              <option value="auto">auto</option>
                              <option value="low">low (省 token)</option>
                            </select>
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <label className="block text-[10px] text-zinc-400 mb-1">最大识别页数</label>
                            <select
                              value={aiCfg.advanced.maxPages}
                              onChange={(e) => persistAdvanced({ maxPages: Number(e.target.value) })}
                              className="w-full bg-[#121622] border border-[#2a3145] rounded px-2 py-1 text-[11px] text-zinc-200 font-mono"
                            >
                              {[1, 2, 4, 6, 8, 10].map((n) => (
                                <option key={n} value={n}>
                                  最多 {n} 页
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] text-zinc-400 mb-1">单页超时 (秒)</label>
                            <select
                              value={aiCfg.advanced.timeoutSec}
                              onChange={(e) => persistAdvanced({ timeoutSec: Number(e.target.value) })}
                              className="w-full bg-[#121622] border border-[#2a3145] rounded px-2 py-1 text-[11px] text-zinc-200 font-mono"
                            >
                              <option value={90}>90s</option>
                              <option value={180}>180s (推荐)</option>
                              <option value={300}>300s</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] text-zinc-400 mb-1">失败自动重试</label>
                            <select
                              value={aiCfg.advanced.maxRetries}
                              onChange={(e) => persistAdvanced({ maxRetries: Number(e.target.value) })}
                              className="w-full bg-[#121622] border border-[#2a3145] rounded px-2 py-1 text-[11px] text-zinc-200 font-mono"
                            >
                              <option value={0}>不重试</option>
                              <option value={1}>1 次</option>
                              <option value={2}>2 次 (推荐)</option>
                              <option value={3}>3 次</option>
                            </select>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 pt-0.5 text-[11px] text-zinc-300">
                          <label className="flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={aiCfg.advanced.jsonMode}
                              onChange={(e) => persistAdvanced({ jsonMode: e.target.checked })}
                              className="rounded accent-blue-500"
                            />
                            <span>强制 JSON 模式（防中文引号/错括号）</span>
                          </label>
                          <label className="flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={aiCfg.advanced.compactOutput}
                              onChange={(e) => persistAdvanced({ compactOutput: e.target.checked })}
                              className="rounded accent-blue-500"
                            />
                            <span>紧凑输出（省 ~70% token 防截断）</span>
                          </label>
                          <label className="flex items-center gap-1.5 cursor-pointer col-span-2">
                            <input
                              type="checkbox"
                              checked={aiCfg.advanced.autoRepairJson}
                              onChange={(e) => persistAdvanced({ autoRepairJson: e.target.checked })}
                              className="rounded accent-blue-500"
                            />
                            <span>JSON 容错修复（自动修正引号/括号/尾逗号，截断时挽救已识别小节）</span>
                          </label>
                        </div>

                        <div>
                          <label className="block text-[10px] text-zinc-400 mb-1">
                            自定义识谱补充提示（可选）
                          </label>
                          <textarea
                            rows={2}
                            value={aiCfg.advanced.customHint}
                            onChange={(e) => persistAdvanced({ customHint: e.target.value })}
                            placeholder="例如：这是竹笛简谱 1=G，前两行是前奏，含跨小节 1、2 房子与波音，请不要漏前奏。"
                            className="w-full bg-[#121622] border border-[#2a3145] rounded px-2 py-1.5 text-[11px] text-zinc-200 placeholder-zinc-600"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Upload Dropzone */}
              <label className="block border-2 border-dashed border-[#2d364d] hover:border-blue-500/70 rounded-xl p-6 text-center cursor-pointer bg-[#10131c] transition">
                <input
                  type="file"
                  accept="image/*,.pdf"
                  disabled={busy}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void handleOmrFile(f);
                  }}
                  className="hidden"
                />
                <Upload className="w-7 h-7 text-blue-400 mx-auto mb-2" />
                <div className="text-zinc-200 font-medium">
                  {busy ? "正在识别曲谱，请稍候..." : "点击上传曲谱图片 (PNG/JPG/WebP) 或 PDF 乐谱"}
                </div>
                <div className="text-[11px] text-zinc-500 mt-1">
                  支持多页 PDF（自动渲染高清晰度页面并识别音符与小节）
                </div>
              </label>

              {/* OMR Result Preview */}
              {omrResult && (
                <div className="p-4 rounded-xl bg-[#10141e] border border-emerald-500/40 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-emerald-300 font-semibold">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>
                        识别完成 · {omrResult.score.measures.length} 小节 · {omrResult.detectedNoteCount} 音符
                      </span>
                      <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-[10px] font-mono">
                        置信度 {Math.round(omrResult.confidence * 100)}%
                      </span>
                    </div>
                    <button
                      onClick={() => applyScore(omrResult.score)}
                      className="px-3.5 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white font-semibold"
                    >
                      应用到工作台编辑
                    </button>
                  </div>
                  {omrResult.warnings.map((w, i) => (
                    <div key={i} className="text-[11px] text-amber-200/90 bg-amber-500/10 rounded p-2">
                      {w}
                    </div>
                  ))}
                  {omrResult.previewImages.length > 0 && (
                    <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto">
                      {omrResult.previewImages.map((src, i) => (
                        <img
                          key={i}
                          src={src}
                          alt={`原谱第 ${i + 1} 页`}
                          className="rounded border border-[#2a3145] w-full object-contain bg-white"
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {tab === "digital" && (
            <div className="space-y-4">
              <label className="block border-2 border-dashed border-[#2d364d] hover:border-blue-500/70 rounded-xl p-6 text-center cursor-pointer bg-[#10131c] transition">
                <input
                  type="file"
                  accept=".xml,.musicxml,.mxl,.mid,.midi,.abc"
                  disabled={busy}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void handleDigitalFile(f);
                  }}
                  className="hidden"
                />
                <FileCode2 className="w-7 h-7 text-emerald-400 mx-auto mb-2" />
                <div className="text-zinc-200 font-medium">
                  {busy ? "解析中..." : "上传 MusicXML (.xml / .musicxml / .mxl)、MIDI (.mid) 或 ABC (.abc)"}
                </div>
                <div className="text-[11px] text-zinc-500 mt-1">
                  完整保留多声部、高低音大谱表、拍号、调号、速度、和弦与歌词
                </div>
              </label>

              <div className="p-3.5 rounded-xl bg-[#10141e] border border-[#252c3f] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-zinc-200">或直接粘贴 ABC 乐谱文本快速生成</span>
                  <button
                    onClick={() => void handleImportAbcText()}
                    disabled={busy}
                    className="px-3 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium"
                  >
                    解析 ABC 文本
                  </button>
                </div>
                <textarea
                  rows={5}
                  value={abcText}
                  onChange={(e) => setAbcText(e.target.value)}
                  className="w-full bg-[#0b0e15] border border-[#2a3145] rounded-md p-2.5 font-mono text-[11px] text-zinc-200"
                />
              </div>
            </div>
          )}

          {tab === "audio-transcribe" && (
            <div className="space-y-4">
              <div className="p-3 rounded-lg bg-blue-500/10 border border-blue-500/30 text-blue-200 text-[11px]">
                自动检测音频的 BPM、拍点与基频旋律曲线，生成与音频时间轴精准同步的可编辑乐谱（适合清唱、钢琴单音、小提琴、长笛、吉他独奏等旋律录音）。
              </div>

              <label className="block border-2 border-dashed border-[#2d364d] hover:border-purple-500/70 rounded-xl p-6 text-center cursor-pointer bg-[#10131c] transition">
                <input
                  type="file"
                  accept="audio/*,.mp3,.wav,.flac,.m4a,.ogg"
                  disabled={busy}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void handleAudioTranscribeNew(f);
                  }}
                  className="hidden"
                />
                <AudioLines className="w-7 h-7 text-purple-400 mx-auto mb-2" />
                <div className="text-zinc-200 font-medium">
                  {busy ? "正在分析音频节拍与旋律..." : "上传音频文件并自动识别生成曲谱"}
                </div>
                <div className="text-[11px] text-zinc-500 mt-1">
                  将同时把音频添加到下方音轨并自动锁定小节同步锚点
                </div>
              </label>

              {project.audioTracks.length > 0 && (
                <div className="space-y-2">
                  <div className="text-zinc-400 font-medium">或从当前项目已有音轨识别：</div>
                  {project.audioTracks.map((tr) => (
                    <div
                      key={tr.id}
                      className="flex items-center justify-between p-2.5 rounded-lg bg-[#10141e] border border-[#252c3f]"
                    >
                      <div>
                        <div className="text-zinc-200 font-medium">{tr.name}</div>
                        <div className="text-[10px] text-zinc-500">
                          {tr.duration.toFixed(1)}s · BPM {tr.analysis?.bpm ?? "-"} ·{" "}
                          {tr.analysis?.detectedKey ?? "-"}
                        </div>
                      </div>
                      <button
                        onClick={() => void handleTranscribeExisting(tr.id, tr.name)}
                        disabled={busy}
                        className="px-3 py-1 rounded bg-purple-600 hover:bg-purple-500 text-white font-medium disabled:opacity-40"
                      >
                        识别旋律
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
