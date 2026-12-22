import React, { useEffect, useState } from "react";
import { Copy, FolderOpen, Music, Plus, Trash2, X } from "lucide-react";
import { useStudioStore } from "../store/useStudioStore";

interface ProjectModalProps {
  open: boolean;
  onClose: () => void;
}

const TEMPLATES = [
  {
    id: "demo-flute" as const,
    name: "归来 · 竹笛独奏简谱示范",
    desc: "1=F 4/4 大字演奏级简谱，含连音线、跨小节延音、波音 ~、换气 v、反复 ||:",
  },
  {
    id: "demo-jasmine" as const,
    name: "茉莉花 · 钢琴弹唱示范",
    desc: "16小节大谱表 + 简谱 + 和弦 + 中文歌词",
  },
  {
    id: "demo-ode" as const,
    name: "欢乐颂 · 钢琴跟奏示范",
    desc: "贝多芬经典主题，含强弱力度与分段记号",
  },
  {
    id: "blank-piano" as const,
    name: "空白钢琴大谱表",
    desc: "8小节高低音大谱表，4/4 拍 C 大调",
  },
  {
    id: "blank-treble" as const,
    name: "空白单行旋律谱",
    desc: "8小节高音谱表，适合声乐/竹笛/小提琴/简谱",
  },
];

export const ProjectModal: React.FC<ProjectModalProps> = ({ open, onClose }) => {
  const project = useStudioStore((s) => s.project);
  const projectsList = useStudioStore((s) => s.projectsList);
  const refreshProjectsList = useStudioStore((s) => s.refreshProjectsList);
  const openProject = useStudioStore((s) => s.openProject);
  const createNewProject = useStudioStore((s) => s.createNewProject);
  const duplicateCurrentProject = useStudioStore((s) => s.duplicateCurrentProject);
  const deleteProjectById = useStudioStore((s) => s.deleteProjectById);
  const renameProject = useStudioStore((s) => s.renameProject);

  const [newName, setNewName] = useState("新曲谱项目");
  const [selectedTpl, setSelectedTpl] = useState<typeof TEMPLATES[number]["id"]>("demo-jasmine");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) void refreshProjectsList();
  }, [open, refreshProjectsList]);

  if (!open) return null;

  const handleCreate = async () => {
    setBusy(true);
    try {
      await createNewProject(newName.trim() || "未命名项目", selectedTpl);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-3xl bg-[#151924] border border-[#2a3145] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
        <div className="px-5 py-3.5 border-b border-[#232938] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FolderOpen className="w-4 h-4 text-blue-400" />
            <h2 className="text-sm font-semibold text-zinc-100">项目管理</h2>
          </div>
          <button onClick={onClose} className="p-1 rounded text-zinc-400 hover:text-white hover:bg-[#22283a]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-5 overflow-y-auto">
          {/* Left: Create New Project */}
          <div className="space-y-3">
            <h3 className="text-xs font-semibold text-zinc-300">新建项目</h3>
            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">项目名称</label>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="w-full bg-[#0e1119] border border-[#2a3145] rounded-md px-3 py-1.5 text-xs text-zinc-100"
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-[11px] text-zinc-400">选择模板</label>
              {TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  onClick={() => setSelectedTpl(tpl.id)}
                  className={`w-full text-left p-2.5 rounded-lg border transition ${
                    selectedTpl === tpl.id
                      ? "bg-blue-600/15 border-blue-500 text-white"
                      : "bg-[#11141e] border-[#232938] text-zinc-300 hover:border-[#37415e]"
                  }`}
                >
                  <div className="text-xs font-medium">{tpl.name}</div>
                  <div className="text-[11px] text-zinc-400 mt-0.5">{tpl.desc}</div>
                </button>
              ))}
            </div>
            <button
              onClick={() => void handleCreate()}
              disabled={busy}
              className="w-full py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition disabled:opacity-50"
            >
              <Plus className="w-4 h-4" />
              {busy ? "创建中..." : "创建并打开项目"}
            </button>

            {project && (
              <div className="pt-3 border-t border-[#232938] space-y-2">
                <label className="block text-[11px] text-zinc-400">重命名当前项目</label>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={project.name}
                    onChange={(e) => renameProject(e.target.value)}
                    className="flex-1 bg-[#0e1119] border border-[#2a3145] rounded px-2.5 py-1 text-xs text-zinc-100"
                  />
                  <button
                    onClick={() => void duplicateCurrentProject()}
                    className="px-2.5 py-1 rounded bg-[#202636] hover:bg-[#2a3247] text-xs text-zinc-200 flex items-center gap-1"
                    title="另存为项目副本"
                  >
                    <Copy className="w-3.5 h-3.5" /> 副本
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Right: Saved Projects List */}
          <div className="space-y-2.5 flex flex-col min-h-0">
            <h3 className="text-xs font-semibold text-zinc-300">
              本地已保存项目 ({projectsList.length})
            </h3>
            <div className="flex-1 overflow-y-auto space-y-2 pr-1">
              {projectsList.map((item) => {
                const isCurrent = item.id === project?.id;
                return (
                  <div
                    key={item.id}
                    className={`p-3 rounded-lg border flex items-center justify-between gap-2 transition ${
                      isCurrent
                        ? "bg-blue-500/10 border-blue-500/50"
                        : "bg-[#11141e] border-[#232938] hover:border-[#37415e]"
                    }`}
                  >
                    <div
                      onClick={() => {
                        if (!isCurrent) {
                          void openProject(item.id);
                          onClose();
                        }
                      }}
                      className="min-w-0 flex-1 cursor-pointer"
                    >
                      <div className="flex items-center gap-1.5">
                        <Music className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                        <span className="text-xs font-medium text-zinc-100 truncate">
                          {item.name}
                        </span>
                        {isCurrent && (
                          <span className="px-1.5 py-0.2 rounded bg-blue-600/30 text-blue-300 text-[10px]">
                            当前
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-zinc-500 mt-1 flex items-center gap-2">
                        <span>{item.measureCount} 小节</span>
                        <span>·</span>
                        <span>{item.audioTrackCount} 条音轨</span>
                        <span>·</span>
                        <span>{new Date(item.updatedAt).toLocaleDateString()}</span>
                      </div>
                    </div>

                    <button
                      onClick={() => {
                        if (window.confirm(`确认删除项目「${item.name}」吗？此操作不可恢复。`)) {
                          void deleteProjectById(item.id);
                        }
                      }}
                      className="p-1.5 rounded text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10"
                      title="删除项目"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
