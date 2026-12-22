import type {
  AudioAnalysis,
  AudioTrack,
  ExportedVideoItem,
  OmrResult,
  ProjectData,
  ProjectSummary,
  ScoreDocument,
} from "../types/project";

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const body = await res.json();
      if (body?.detail) msg = String(body.detail);
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export const api = {
  listProjects(): Promise<ProjectSummary[]> {
    return reqJson<ProjectSummary[]>("/api/projects");
  },
  getDefaultProject(): Promise<ProjectData> {
    return reqJson<ProjectData>("/api/projects/default");
  },
  getProject(id: string): Promise<ProjectData> {
    return reqJson<ProjectData>(`/api/projects/${id}`);
  },
  createProject(
    name: string,
    template: "demo-jasmine" | "demo-ode" | "demo-flute" | "blank-treble" | "blank-piano"
  ): Promise<ProjectData> {
    return reqJson<ProjectData>("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, template }),
    });
  },
  saveProject(project: ProjectData): Promise<ProjectData> {
    return reqJson<ProjectData>(`/api/projects/${project.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(project),
    });
  },
  duplicateProject(id: string, name?: string): Promise<ProjectData> {
    const q = name ? `?name=${encodeURIComponent(name)}` : "";
    return reqJson<ProjectData>(`/api/projects/${id}/duplicate${q}`, { method: "POST" });
  },
  deleteProject(id: string): Promise<{ deleted: boolean }> {
    return reqJson<{ deleted: boolean }>(`/api/projects/${id}`, { method: "DELETE" });
  },
  async importDigitalScore(
    projectId: string,
    file: File
  ): Promise<{ score: ScoreDocument; source: string; filename: string }> {
    const fd = new FormData();
    fd.append("file", file);
    return reqJson(`/api/projects/${projectId}/import/score`, {
      method: "POST",
      body: fd,
    });
  },
  async importOmr(
    projectId: string,
    file: File,
    opts: {
      mode: "local" | "ai-vision";
      provider?: "openai" | "deepseek" | "gemini";
      apiKey?: string;
      baseUrl?: string;
      model?: string;
      options?: Record<string, unknown>;
    }
  ): Promise<OmrResult> {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("mode", opts.mode);
    if (opts.provider) fd.append("provider", opts.provider);
    if (opts.apiKey) fd.append("apiKey", opts.apiKey);
    if (opts.baseUrl) fd.append("baseUrl", opts.baseUrl);
    if (opts.model) fd.append("model", opts.model);
    if (opts.options) fd.append("options", JSON.stringify(opts.options));
    return reqJson<OmrResult>(`/api/projects/${projectId}/import/omr`, {
      method: "POST",
      body: fd,
    });
  },
  async uploadAudio(projectId: string, file: File): Promise<AudioTrack> {
    const fd = new FormData();
    fd.append("file", file);
    return reqJson<AudioTrack>(`/api/projects/${projectId}/audio/upload`, {
      method: "POST",
      body: fd,
    });
  },
  reanalyzeAudio(
    projectId: string,
    trackId: string,
    beatsPerMeasure: number
  ): Promise<{ trackId: string; analysis: AudioAnalysis }> {
    return reqJson(
      `/api/projects/${projectId}/audio/${trackId}/analyze?beatsPerMeasure=${beatsPerMeasure}`,
      { method: "POST" }
    );
  },
  transcribeAudio(
    projectId: string,
    trackId: string,
    beatsPerMeasure: number
  ): Promise<{ score: ScoreDocument; analysis: AudioAnalysis }> {
    return reqJson(
      `/api/projects/${projectId}/audio/${trackId}/transcribe?beatsPerMeasure=${beatsPerMeasure}`,
      { method: "POST" }
    );
  },
  listExports(projectId: string): Promise<ExportedVideoItem[]> {
    return reqJson<ExportedVideoItem[]>(`/api/projects/${projectId}/exports`);
  },
};
