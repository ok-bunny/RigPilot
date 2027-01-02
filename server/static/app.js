"use strict";

const state = {
  token: sessionStorage.getItem("rigpilot_token") || "",
  user: null,
  agents: [],
  summary: { total: 0, online: 0, offline: 0, normal_mining: 0, alerts: 0, active_commands: 0 },
  commands: [],
  hashrateHistory: null,
  hashrateHistoryError: "",
  hashrateHistoryFetchedAt: 0,
  workload: null,
  workloadError: "",
  workloadLoading: false,
  workloadHasRequested: false,
  workloadRequestId: 0,
  workloadLastRequestAt: 0,
  workloadFollowSettlement: true,
  workloadAppliedSettlement: null,
  workloadPreferences: { mode: "multiple", coins: null, weights: {} },
  workloadPreferencesUser: "",
  workloadPreferencesStorageError: false,
  workloadRevenueAmount: "",
  workloadOwners: { initialized: false, revision: 0, groups: [] },
  workloadOwnersUser: "",
  workloadOwnersLoaded: false,
  workloadOwnersBusy: "",
  workloadOwnersRequestId: 0,
  workloadOwnersLegacy: null,
  workloadOwnerDraft: null,
  workloadOwnerError: "",
  settlementNote: { settlement_at: null, legacy_note: null, updated_at: null, updated_by: null, revision: 0 },
  settlementNoteLoaded: false,
  settlementNoteError: "",
  settlementNoteNotice: "",
  settlementNoteDirty: false,
  settlementNoteSaving: false,
  users: [],
  passwordChangeRequest: null,
  setupState: null, setupLoading: false, setupSaving: false, setupRequestId: 0, setupError: "",
  wallets: [],
  pools: [],
  minerPackages: [],
  minerPackageCatalogStale: false,
  minerScripts: [], minerScriptsStale: false, scriptView: null, scriptIndex: null,
  minerPackageLimits: null,
  minerPackageRepair: null,
  agentReleases: [],
  agentUpdates: [],
  agentUpdateRequests: {},
  agentUpdateRequestSequence: 0,
  updateBatchRequest: null,
  miningRequests: new Map(),
  agentUpdateDismissals: {},
  managedMiners: [],
  minerAdapters: [],
  flightSheets: [],
  page: "dashboard",
  filter: "all",
  selectedAgent: null,
  selectedAction: null,
  selectedDeployType: null,
  deviceLog: null,
  deviceLogRequestId: 0,
  deviceHashrateHistory: null,
  deviceHashrateRequestId: 0,
  deviceDetailTab: "gpus",
  controllerNodeView: null,
  drawerNetworkAgentId: null,
  disclosureStates: new Map(),
  fleetNodesVisible: false,
  miningResidueRepair: null,
  miningResidueRepairToken: 0,
  minerCacheCleanup: null,
  minerCacheCleanupToken: 0,
  liveMinerLog: null,
  liveMinerLogToken: 0,
  deviceGpuOcTarget: null,
  deviceGpuOcBatchTarget: null,
  ocReport: null,
  ocTemplates: null,
  miningControlBatchAction: "",
  configurationRefreshDismissals: {},
  editingWalletId: null,
  editingPoolId: null,
  editingFlightSheetId: null,
  flightMigrationSourceId: null,
  flightHistoricalReadOnly: false,
  flightMinerConfigPrefix: null,
  flightEditorReturnTop: 0,
  refreshing: false,
  refreshId: 0,
  refreshController: null,
  nextRefresh: null,
  deployView: null,
  flightRequests: new Map(),
  miningBatchView: null,
  miningBatchRequest: null,
  authEpoch: 0,
  renderedEpoch: null,
  drawerMarkup: null,
  enrollmentRequestId: 0,
  selectedAgentTelemetry: [],
  selectedAgentTelemetryId: null,
  deviceTelemetryRequestId: 0,
};

const API_TIMEOUT_MS = 20_000;
const LARGE_UPLOAD_TIMEOUT_MS = 15 * 60_000;
const WORKLOAD_SETTLEMENT_NOTE_PATH = "/api/workload-settlement-note";
const MINING_RESIDUE_REPAIR_CAPABILITY = "managed_mining.residue_repair.v1";
const MINER_CACHE_CLEANUP_CAPABILITY = "managed_mining.cache_cleanup.v1";
const MINER_CACHE_SCAN_ACTION = "scan_miner_cache.v1";
const MINER_CACHE_CLEANUP_ACTION = "cleanup_miner_cache.v1";
const MINING_RESIDUE_SELECTIVE_CAPABILITY = "managed_mining.residue_repair.selective.v1";
const MINING_RESIDUE_EXPLICIT_CANDIDATE_CAPABILITY = "managed_mining.residue_repair.explicit_candidate.v1";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

// Semantic keys stay stable through telemetry updates, sorting and filtering.
function disclosureKey(...identity) {
  return JSON.stringify([state.authEpoch, ...identity.map((part) => String(part ?? ""))]);
}

function rememberDisclosures(root) {
  if (!root) return;
  for (const details of root.querySelectorAll("details[data-disclosure-key]")) {
    state.disclosureStates.set(details.dataset.disclosureKey, details.open);
  }
}

function restoreDisclosures(root) {
  if (!root) return;
  for (const details of root.querySelectorAll("details[data-disclosure-key]")) {
    const key = details.dataset.disclosureKey;
    if (state.disclosureStates.has(key)) details.open = state.disclosureStates.get(key);
    details.addEventListener("toggle", () => {
      // Native toggle events can arrive after this node has been replaced.
      if (details.isConnected) state.disclosureStates.set(key, details.open);
    });
  }
}

function themeColor(name, fallback) {
  return window.getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

const actionNames = {
  collect_diagnostics: "采集诊断信息",
  collect_miner_logs: "采集矿工日志",
  stop_mining: "停止挖矿",
  restart_mining: "重启挖矿",
  restart_service: "重启服务",
  reboot: "重启主机",
  shutdown: "关闭主机",
  apply_flight_sheet: "应用飞行表",
  remove_flight_sheet: "去除飞行表",
  "scan_mining_residue.v1": "扫描矿工残留",
  "cleanup_mining_residue.v1": "清理矿工残留",
  "scan_miner_cache.v1": "扫描旧矿工缓存",
  "cleanup_miner_cache.v1": "清理旧矿工缓存",
  configure_mining_autostart: "设置开机自启挖矿",
  apply_gpu_profile: "应用 GPU OC 配置",
  "agent_update.v1": "更新被控端",
  "collect_update_forensics.v1": "更新失败取证",
};

// Actions an operator may cancel while the Agent is already executing them
// (server-side ledger close; the device-side thread is not interrupted).
const RUNTIME_CANCELLABLE_ACTIONS = new Set(["apply_gpu_profile"]);

// NVIDIA's product specification fixes the memory generation for these
// models even when Linux NVML does not expose the DRAM maker.
const gpuModelMemoryTypes = {
  "rtx 5060 ti": "GDDR7",
  "rtx 5080": "GDDR7",
};

const gpuOcFields = [
  "power_limit_w",
  "core_clock_offset_mhz",
  "core_clock_lock_mhz",
  "memory_clock_offset_mhz",
  "memory_clock_lock_mhz",
  "fan_percent",
];

const historicalAgentReleaseNotes = {
  "Linux 0.6.8: repaired independent updater readiness and Linux local/Spark Shell/SFTP access": "Linux 0.6.8：修复独立更新器就绪检测，并增加 Linux 本地/Spark Shell 与 SFTP 访问",
  "Agent 0.6.7: all-device IP reporting, update diagnostics, Linux-compatible controller fields": "Agent 0.6.7：全设备 IP 上报、更新诊断及 Linux 兼容控制端字段",
};

const auditNames = {
  bootstrap_admin: "初始化管理员",
  login_succeeded: "登录成功",
  login_failed: "登录失败",
  session_revoked: "注销当前会话",
  controller_node_latency_requested: "申请检测节点延迟",
  controller_node_latency_completed: "节点延迟检测已完成",
  controller_node_latency_interrupted: "节点延迟检测被其他操作取消",
  miner_package_repaired: "矿工原包已补回",
  miner_package_cleanup_pending: "矿工包待清理",
  enrollment_token_created: "创建接入码",
  agent_enrolled: "设备接入",
  agent_updated: "更新设备",
  agent_deleted: "删除设备",
  controller_node_switch_requested: "申请切换控制端节点",
  controller_node_switch_succeeded: "收到目标节点心跳",
  controller_node_switch_failed: "控制端节点切换失败",
  command_queued: "下发任务",
  command_running: "任务开始",
  command_succeeded: "任务成功",
  command_failed: "任务失败",
  command_expired: "任务已过期",
  command_cancelled: "取消任务",
  command_abandoned: "结束遗留任务",
  wallet_created: "创建钱包",
  wallet_updated: "修改钱包",
  wallet_deleted: "删除钱包",
  miner_package_created: "登记矿工软件包",
  miner_package_deleted: "删除矿工软件包",
  flight_sheet_created: "创建飞行表",
  flight_sheet_updated: "修改飞行表",
  flight_sheet_deleted: "删除飞行表",
  configuration_reapply: "自动重下发配置",
  gpu_profile_created: "创建 GPU 配置",
  gpu_profile_deleted: "删除 GPU 配置",
  user_created: "创建用户",
  user_disabled: "停用用户",
  user_deleted: "删除用户",
  miner_package_uploaded: "上传矿工软件包",
  miner_package_imported: "导入矿工软件包",
  agent_release_created: "上传被控端版本",
  agent_release_deleted: "删除被控端版本",
  agent_update_queued: "创建被控端更新",
  agent_update_download_started: "下载被控端更新",
  agent_update_activating: "激活被控端更新",
  agent_update_target_connected: "新版被控端已回连",
  agent_update_succeeded: "被控端更新成功",
  agent_update_failed: "被控端更新失败",
  agent_update_activation_failed: "被控端更新激活失败",
  agent_update_dispatch_rejected: "更新任务下发被拒绝",
  miner_cache_dispatch_rejected: "矿工缓存任务下发被拒绝",
  flight_sheet_dispatch_rejected: "飞行表下发被拒绝",
  mining_restart_dispatch_rejected: "重启挖矿任务下发被拒绝",
  preboot_power_command_expired: "上次启动前的电源任务已过期",
  legacy_gpu_oc_migration_failed: "旧版显卡超频配置迁移失败",
  agent_update_rollback_reported: "被控端已确认回滚",
  agent_update_replacement_stalled: "被控端更新疑似卡滞",
  agent_update_forensics_queued: "排队更新失败取证",
  agent_update_cancelled: "取消被控端更新",
  hashrate_spike_rejected: "拒绝异常算力样本",
  remote_session_created: "创建远程会话",
  remote_session_opened: "远程会话已连接",
  remote_session_closed: "关闭远程会话",
  remote_session_failed: "远程会话失败",
  remote_session_expired: "远程会话已过期",
  nvidia_driver_inspection_queued: "查询 NVIDIA 驱动更新",
  nvidia_driver_update_queued: "创建 NVIDIA 驱动更新",
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

async function api(path, options = {}) {
  const requestOptions = { ...options };
  const timeoutMs = Number.isFinite(Number(requestOptions.timeoutMs))
    ? Math.max(0, Number(requestOptions.timeoutMs))
    : API_TIMEOUT_MS;
  delete requestOptions.timeoutMs;
  const externalSignal = requestOptions.signal;
  const controller = new AbortController();
  const abortFromExternal = () => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) abortFromExternal();
  else externalSignal?.addEventListener("abort", abortFromExternal, { once: true });
  const timeoutId = timeoutMs > 0
    ? window.setTimeout(() => controller.abort(new DOMException("Request timed out", "TimeoutError")), timeoutMs)
    : 0;
  const tokenAtRequest = state.token;
  const headers = { Accept: "application/json", ...(requestOptions.headers || {}) };
  if (tokenAtRequest) headers.Authorization = `Bearer ${tokenAtRequest}`;
  const bodyIsBinary = requestOptions.body instanceof Blob
    || requestOptions.body instanceof ArrayBuffer
    || ArrayBuffer.isView(requestOptions.body)
    || requestOptions.body instanceof FormData;
  if (requestOptions.body && typeof requestOptions.body !== "string" && !bodyIsBinary) {
    headers["Content-Type"] = "application/json";
    requestOptions.body = JSON.stringify(requestOptions.body);
  }
  try {
    const response = await fetch(path, { ...requestOptions, headers, signal: controller.signal });
    if (response.status === 401 && tokenAtRequest && state.token === tokenAtRequest) {
      logout(false, state.passwordChangeRequest ? "pending" : "expired");
    }
    let data = null;
    const type = response.headers.get("content-type") || "";
    if (type.includes("application/json")) data = await response.json();
    if (!response.ok) {
      const detail = typeof data?.detail === "string"
        ? data.detail
        : Array.isArray(data?.detail)
          ? data.detail.map((item) => `${(item.loc || []).slice(1).join(".")}: ${item.msg || "输入无效"}`).join("；")
          : `请求失败 (${response.status})`;
      const responseError = new Error(detail);
      responseError.status = response.status;
      throw responseError;
    }
    return data;
  } catch (error) {
    if (controller.signal.aborted && !externalSignal?.aborted && timeoutMs > 0) {
      const timeoutError = new Error(`请求超时（${Math.ceil(timeoutMs / 1000)} 秒）`);
      timeoutError.name = "TimeoutError";
      throw timeoutError;
    }
    throw error;
  } finally {
    if (timeoutId) window.clearTimeout(timeoutId);
    externalSignal?.removeEventListener("abort", abortFromExternal);
  }
}

function toast(message, kind = "success") {
  const region = $("#toastRegion");
  const error = kind === "error";
  const element = document.createElement("div");
  element.className = error ? "toast error" : "toast";
  const body = document.createElement("span");
  body.textContent = message;
  const close = document.createElement("button");
  close.type = "button";
  close.setAttribute("aria-label", "关闭提示");
  close.textContent = "×";
  element.append(body, close);
  const last = region.lastElementChild;
  if (last?.className === element.className && last.firstElementChild.textContent === body.textContent) last.remove();
  region.append(element);
  let timer;
  const pause = () => clearTimeout(timer);
  const schedule = () => {
    pause();
    timer = setTimeout(() => element.remove(), error ? 8500 : 3800);
  };
  close.addEventListener("click", () => { pause(); element.remove(); });
  element.addEventListener("mouseenter", pause);
  element.addEventListener("mouseleave", schedule);
  element.addEventListener("focusin", pause);
  element.addEventListener("focusout", schedule);
  schedule();
}

function roleLabel(role) {
  return { admin: "管理员", operator: "运维人员", viewer: "查看者" }[role] || role;
}

function osLabel(agent) {
  const os = (agent.os_family || "").toLowerCase();
  if (os.includes("win")) return { short: "WIN", className: "windows" };
  if (os.includes("linux") || os.includes("ubuntu")) return { short: "LIN", className: "ubuntu" };
  return { short: os.slice(0, 3).toUpperCase() || "SYS", className: "" };
}

function statusLabel(status) {
  return { online: "在线", offline: "离线", disabled: "已停用" }[status] || status;
}

function commandStatus(status) {
  return {
    queued: "等待设备", dispatched: "已送达", running: "执行中", succeeded: "成功",
    failed: "失败", cancelled: "已取消", expired: "已过期",
  }[status] || status;
}

function commandErrorMessage(command) {
  const error = String(command?.error || "");
  const profileMatch = error.match(/^(primary|secondary)\.miner_profile is not in the local allowlist(?:; allowed values: (.+))?$/);
  if (profileMatch) {
    const role = profileMatch[1] === "primary" ? "主挖" : "副挖";
    const translated = profileMatch[2]
      ? `${role}本地模板不允许；该设备允许值：${profileMatch[2]}`
      : `${role}本地模板不允许；Windows 便携版请填写 default，自定义版本请查看受控端 miner_profile_allowlist`;
    return `${translated}；原始错误：${error}`;
  }
  if (error.startsWith("temporary SRBMiner GPU OC reset process did not become ready:")) {
    return `SRBMiner 临时 OC 复位进程未能完成就绪确认；临时进程已清理，原飞行表未被替换。请检查矿工日志、显卡驱动和管理员权限后重试；原始错误：${error}`;
  }

  const knownAgentErrors = {
    "previous managed miner exited or restarted itself, but no unique exact replacement could be verified; refusing to start a duplicate miner (inspect/stop the miner manually or reboot the host)": "检测到先前由 Agent 管理的矿工已退出或自行重启，但无法唯一确认替代进程；为避免重复启动，本次已拒绝启动。请手动检查并停止残留矿工进程，或重启主机",
    "previous managed miner API is still listening; refusing to start a duplicate miner": "旧矿工的本地 API 仍在监听，说明矿工或其监管进程可能仍存活；为避免重复挖矿，本次未启动新进程",
    "previous managed miner identity became ambiguous during orphan confirmation; refusing to start a duplicate miner": "自动核对残留期间出现了身份不明确的同名矿工；系统没有结束该进程，也没有启动新的矿工",
    "managed miner process state changed during orphan cleanup": "自动核对残留期间运行记录发生变化；本次未继续启动，请重试原操作",
    "previous managed miner PID creation time no longer matches; refusing to start a duplicate miner": "旧运行记录中的 PID 已被其他创建时间的进程占用；为避免误杀进程或重复挖矿，本次已拒绝启动。请在设备详情中使用“修复挖矿状态”",
    "managed miner process state changed during preboot cleanup": "清理上次开机留下的矿工记录时状态发生变化；请在设备详情中重新执行“修复挖矿状态”",
    "managed miner residue cleanup was blocked by ambiguous or changed process identity": "矿工身份在扫描后发生变化或仍不明确；系统没有结束任何不确定进程，请重新扫描",
    "SRBMiner did not report any GPU devices": "SRBMiner 没有报告任何可用的 GPU，请检查显卡驱动、设备筛选和矿工权限",
    "SRBMiner GPU discovery failed": "SRBMiner GPU 探测失败，请检查显卡驱动、矿工包及执行权限",
    "managed miner exited during startup": "受管矿工在启动过程中退出，请查看矿工日志确认参数或驱动错误",
    "managed miner could not be started": "受管矿工无法启动，请检查矿工包、启动参数和系统权限",
    "managed mining is disabled by local configuration": "被控端本地配置已禁用受管挖矿",
    "managed miner requires an installed package": "飞行表使用的矿工软件包尚未安装到被控端",
    "managed miner package was not installed": "飞行表使用的矿工软件包未成功安装到被控端",
    "installed managed miner package is missing": "被控端已登记的矿工软件包文件缺失",
    "active flight sheet is not configured": "被控端尚未配置活动飞行表",
    "active flight sheet does not exist": "被控端的活动飞行表文件不存在",
    "active flight sheet is invalid": "被控端的活动飞行表内容无效",
    "no NVIDIA PCI display or compute device was found": "没有检测到 NVIDIA PCI 显示或计算设备",
    "Ubuntu did not report a supported NVIDIA driver package for this hardware": "Ubuntu 没有为本机硬件报告受支持的 NVIDIA 驱动包",
    "Ubuntu APT has no installable candidate for the supported NVIDIA driver": "本机可信软件源中没有可安装的 NVIDIA 驱动版本",
    "the NVIDIA driver plan changed; query supported drivers again": "本机可信软件源的最新驱动计划已经变化，请重新查询后再更新",
    "the requested NVIDIA driver plan was not produced by the latest local query": "提交的驱动计划不是设备最近一次本地查询结果，请重新查询",
    "driver downgrade is never allowed": "不允许通过在线更新降级 NVIDIA 驱动",
    "the supported NVIDIA driver is already current": "当前加载的 NVIDIA 驱动已经是本机可信软件源最新可安装版本",
    "another NVIDIA driver operation is already running": "设备上已有 NVIDIA 驱动后台事务正在运行",
    "the NVIDIA driver plan changed after the final APT refresh; query again": "APT 刷新后最新可安装驱动发生变化，请重新查询",
    "the NVIDIA driver update is no longer applicable": "该 NVIDIA 驱动更新计划已不再适用，请重新查询",
    "the expected NVIDIA driver was not loaded after reboot": "重启后没有加载预期的 NVIDIA 驱动，请检查内核模块与 Secure Boot 状态",
  };
  const translated = knownAgentErrors[error];
  return translated ? `${translated}；原始错误：${error}` : error;
}

function metric(value, suffix = "%") {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return "—";
  const number = Number(value);
  return Number.isFinite(number) ? `${Math.round(number)}${suffix}` : "—";
}

function clampPercent(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(100, number)) : 0;
}

function cpuTemperatureC(metrics) {
  const source = metrics && typeof metrics === "object" ? metrics : {};
  const cpu = source.cpu && typeof source.cpu === "object" ? source.cpu : {};
  const value = cpu.temperature_c ?? source.cpu_temperature_c;
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const number = Number(value);
  // Ignore corrupt sensor values instead of presenting a misleading 0 °C or
  // an impossible temperature. The range also leaves room for sub-zero rigs.
  return Number.isFinite(number) && number >= -40 && number <= 150 ? number : null;
}

function cpuTemperatureLabel(metrics, missingLabel = "") {
  const temperature = cpuTemperatureC(metrics);
  return temperature == null ? missingLabel : `${Math.round(temperature)}°C`;
}

function formatTime(value, relative = true) {
  if (!value) return "从未";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "未知";
  if (!relative) return date.toLocaleString("zh-CN", { hour12: false });
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 10) return "刚刚";
  if (seconds < 60) return `${seconds} 秒前`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`;
  return date.toLocaleDateString("zh-CN");
}

function formatBytes(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let amount = bytes / 1024;
  let unit = units[0];
  for (let index = 1; index < units.length && amount >= 1024; index += 1) {
    amount /= 1024;
    unit = units[index];
  }
  return `${amount >= 10 ? amount.toFixed(1) : amount.toFixed(2)} ${unit}`;
}

function loginView(show, code = "expired", token = "") {
  $("#appView").classList.toggle("hidden", show);
  state.syncGateSpot?.();
  if (show && typeof window !== "undefined") void window.rigpilotLeaveSession?.(code, token);
}

function logout(showNotice = true, code = "expired") {
  const token = state.token;
  if (showNotice && !token) return;
  if (state.ocReport?.watch) stopOcWatch(state.ocReport, "登录已结束");
  stopLiveMinerLogs();
  if (state.scriptView) closeScriptDialog();
  state.authEpoch += 1;
  state.refreshId += 1;
  state.refreshController?.abort();
  const stored = sessionStorage.getItem?.("rigpilot_token");
  if (!stored || stored === token) sessionStorage.removeItem("rigpilot_token");
  Object.assign(state, {
    token: "", user: null, agents: [], commands: [], users: [], passwordChangeRequest: null, minerPackageRepair: null,
    setupState: null, setupLoading: false, setupSaving: false, setupRequestId: (state.setupRequestId || 0) + 1, setupError: "",
    hashrateHistory: null, hashrateHistoryError: "",
    workload: null, workloadError: "", workloadLoading: false,
    workloadHasRequested: false, workloadRequestId: 0, workloadLastRequestAt: 0,
    workloadFollowSettlement: true, workloadAppliedSettlement: null,
    workloadPreferences: { mode: "multiple", coins: null, weights: {} }, workloadPreferencesUser: "",
    workloadPreferencesStorageError: false, workloadRevenueAmount: "",
    workloadOwners: { initialized: false, revision: 0, groups: [] }, workloadOwnersUser: "",
    workloadOwnersLoaded: false, workloadOwnersBusy: "", workloadOwnersRequestId: state.workloadOwnersRequestId + 1, workloadOwnersLegacy: null,
    workloadOwnerDraft: null, workloadOwnerError: "",
    settlementNote: { settlement_at: null, legacy_note: null, updated_at: null, updated_by: null, revision: 0 },
    settlementNoteLoaded: false, settlementNoteError: "", settlementNoteNotice: "",
    settlementNoteDirty: false, settlementNoteSaving: false,
    wallets: [], pools: [], minerPackages: [], minerPackageLimits: null, agentReleases: [], agentUpdates: [], agentUpdateRequests: {}, agentUpdateRequestSequence: state.agentUpdateRequestSequence + 1, managedMiners: [], minerAdapters: [], flightSheets: [],
    summary: { total: 0, online: 0, offline: 0, alerts: 0, active_commands: 0 },
    selectedAgent: null, selectedAction: null, selectedDeployType: null,
    deviceLog: null, deviceLogRequestId: state.deviceLogRequestId + 1, deviceHashrateHistory: null, deviceHashrateRequestId: state.deviceHashrateRequestId + 1, deviceDetailTab: "gpus",
    liveMinerLog: null, liveMinerLogToken: 0,
    miningResidueRepair: null, miningResidueRepairToken: state.miningResidueRepairToken + 1,
    minerCacheCleanup: null, minerCacheCleanupToken: state.minerCacheCleanupToken + 1,
    deviceGpuOcTarget: null,
    deviceGpuOcBatchTarget: null,
    minerPackageCatalogStale: false, minerScripts: [], minerScriptsStale: false, scriptView: null, scriptIndex: null,
    ocReport: null, ocTemplates: null,
    configurationRefreshDismissals: {}, agentUpdateDismissals: {}, disclosureStates: new Map(),
    fleetNodesVisible: false,
    editingWalletId: null, editingPoolId: null, editingFlightSheetId: null,
    flightMigrationSourceId: null, flightHistoricalReadOnly: false, flightMinerConfigPrefix: null,
    filter: "all", refreshing: false, refreshController: null, nextRefresh: null,
    deployView: null, flightRequests: new Map(), updateBatchRequest: null, miningRequests: new Map(), miningBatchView: null, miningBatchRequest: null,
    selectedAgentTelemetry: [], selectedAgentTelemetryId: null,
  });
  $$('dialog[open]').forEach((dialog) => dialog.close());
  setWorkloadPreset(24, false, true);
  closeDrawer();
  $("#enrollmentToken").textContent = "";
  $("#agentCommand").textContent = "";
  $("#serviceName").value = "";
  $("#confirmName").value = "";
  $("#deviceSearch").value = "";
  expandedFleetId = null;
  for (const selector of ["#passwordChangeCurrent", "#passwordChangeNew", "#passwordChangeConfirm"]) {
    const input = $(selector);
    if (input) input.value = "";
  }
  renderAll();
  loginView(true, showNotice ? "signedOut" : code, token);
}

async function enterApp() {
  const token = state.token;
  const epoch = state.authEpoch;
  const user = state.user || await api("/api/auth/me");
  if (token !== state.token || epoch !== state.authEpoch) return;
  state.user = user;
  loadWorkloadPreferences();
  loadWorkloadOwners();
  $("#currentUsername").textContent = state.user.username;
  $("#currentRole").textContent = roleLabel(state.user.role);
  $("#userAvatar").textContent = state.user.username.slice(0, 1).toUpperCase();
  $$(".admin-only").forEach((element) => element.classList.toggle("hidden", state.user.role !== "admin"));
  $$(".operator-only").forEach((element) => element.classList.toggle("hidden", state.user.role === "viewer"));
  showPage("dashboard");
  const loaded = await refreshAll();
  if (token !== state.token || epoch !== state.authEpoch) return;
  if (!loaded) throw new Error("控制台数据加载失败，请检查服务器后重试");
  loginView(false);
  if (state.user?.role === "admin") await loadSetupState({ autoOpen: true });
}

async function refreshAll(silent = false) {
  if (!state.token) return false;
  // A save can finish while the previous GET still contains the old record.
  // Supersede that read, coalesce simultaneous callers, and let every caller
  // await the replacement. A timer tick never interrupts a slow request.
  if (state.nextRefresh) {
    if (!silent) state.nextRefresh.silent = false;
    return state.nextRefresh.promise;
  }
  if (state.refreshing) {
    const next = {silent, epoch:state.authEpoch, token:state.token};
    state.nextRefresh = next;
    next.promise = Promise.resolve().then(() => {
      if (state.nextRefresh !== next) return false;
      state.nextRefresh = null;
      state.refreshing = false;
      if (next.epoch !== state.authEpoch || next.token !== state.token) return false;
      return refreshAll(next.silent);
    });
    state.refreshController?.abort();
    return next.promise;
  }
  const refreshId = ++state.refreshId;
  const authEpoch = state.authEpoch;
  const tokenAtStart = state.token;
  const controller = new AbortController();
  state.refreshing = true;
  state.refreshController = controller;
  if (!silent) $("#refreshButton").classList.add("spinning");
  $("#refreshButton").setAttribute("aria-busy", "true");
  try {
    const stillCurrent = () => refreshId === state.refreshId
      && authEpoch === state.authEpoch
      && tokenAtStart === state.token
      && !controller.signal.aborted;
    const settled = (key, promise) => promise
      .then((data) => ({ key, ok: true, data }))
      .catch((error) => ({ key, ok: false, error }));
    const request = (key, path) => settled(key, api(path, { signal: controller.signal }));
    const hashrateHistoryDue = !silent
      || !state.hashrateHistoryFetchedAt
      || Date.now() - state.hashrateHistoryFetchedAt >= 60000;
    const hashrateHistoryRequest = hashrateHistoryDue
      ? request("hashrateHistory", "/api/hashrate-history?hours=24&bucket_minutes=5")
      : Promise.resolve({ key: "hashrateHistory", ok: true, data: state.hashrateHistory, cached: true });
    const selectedAgentId = state.selectedAgent?.id || null;
    const telemetryRequestId = selectedAgentId ? ++state.deviceTelemetryRequestId : null;
    // Only reconcile acknowledgements known before this complete active-job snapshot.
    // A POST that finishes while the GET is in flight belongs to the next refresh.
    const queuedUpdates = Object.entries(state.agentUpdateRequests || {})
      .filter(([, item]) => item?.status === "queued" && item.commandId);
    const secondaryRequests = [
      request("commands", "/api/commands?limit=100&include_all_active=true"),
      hashrateHistoryRequest,
      request("wallets", "/api/wallets"),
      request("pools", "/api/pools"),
      request("minerPackages", "/api/miner-packages"),
      request("minerScripts", "/api/miner-scripts"),
      request("minerPackageLimits", "/api/miner-packages/limits"),
      state.user?.role === "admin"
        ? request("agentReleases", "/api/agent-releases")
        : Promise.resolve({ key: "agentReleases", ok: true, data: [] }),
      state.user?.role === "admin"
        ? request("agentUpdates", "/api/agent-updates?limit=100&include_all_active=true")
        : Promise.resolve({ key: "agentUpdates", ok: true, data: [] }),
      request("managedMiners", "/api/managed-miners"),
      request("minerAdapters", "/api/miner-adapters"),
      request("flightSheets", "/api/flight-sheets"),
      request("settlementNote", WORKLOAD_SETTLEMENT_NOTE_PATH),
      state.user?.role === "admin"
        ? request("users", "/api/users")
        : Promise.resolve({ key: "users", ok: true, data: [] }),
    ];
    if (selectedAgentId) {
      secondaryRequests.push(request(
        "selectedAgentTelemetry",
        `/api/agents/${encodeURIComponent(selectedAgentId)}/telemetry?limit=60`,
      ));
    }
    const secondaryPromise = Promise.all(secondaryRequests);
    const [summaryResult, agentsResult] = await Promise.all([
      request("summary", "/api/summary"),
      request("agents", "/api/agents"),
    ]);
    if (!stillCurrent()) return false;
    if (summaryResult.ok) state.summary = summaryResult.data;
    else console.warn("Summary refresh failed", summaryResult.error);
    if (!agentsResult.ok) {
      state.showSyncStatus?.(true);
      if (!silent) toast(agentsResult.error?.message || "设备列表刷新失败", "error");
      return false;
    }
    const agents = Array.isArray(agentsResult.data) ? agentsResult.data : [];
    const changed = new Set();
    if (state.page === "agentReleases" && !sameViewData(state.agents, agents)) changed.add("agents");
    state.agents = agents;
    if (state.selectedAgent) {
      const updated = agents.find((agent) => agent.id === state.selectedAgent.id) || null;
      if (updated) state.selectedAgent = updated;
      else closeDrawer();
    }
    renderAll("live");
    $("#lastRefresh").textContent = `更新于 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`;
    refreshSelectedAgentDrawer(true);

    const secondaryResults = await secondaryPromise;
    if (!stillCurrent()) return false;
    const failed = [];
    for (const result of secondaryResults) {
      if (!result.ok) {
        changed.add(result.key);
        if (result.key === "minerPackages") state.minerPackageCatalogStale = true;
        if (result.key === "minerScripts") state.minerScriptsStale = true;
        if (result.key === "minerPackageLimits") state.minerPackageLimits = null;
        if (result.key === "settlementNote") {
          state.settlementNoteLoaded = false;
          state.settlementNoteError = result.error?.message || "结算时间读取失败";
        }
        failed.push(result);
        continue;
      }
      if ((result.key === "minerPackages" && state.minerPackageCatalogStale)
          || (result.key === "minerScripts" && state.minerScriptsStale)
          || (result.key === "hashrateHistory" && state.hashrateHistoryError)) changed.add(result.key);
      if (result.key === "minerPackages") state.minerPackageCatalogStale = false;
      if (result.key === "minerScripts") state.minerScriptsStale = false;
      if (result.key === "hashrateHistory") {
        if (!result.cached && !sameViewData(state.hashrateHistory, result.data)) changed.add(result.key);
        state.hashrateHistory = result.data;
        state.hashrateHistoryError = "";
        if (!result.cached) state.hashrateHistoryFetchedAt = Date.now();
      } else if (result.key === "selectedAgentTelemetry") {
        if (selectedAgentId && state.selectedAgent?.id === selectedAgentId
            && telemetryRequestId === state.deviceTelemetryRequestId) {
          if (!sameViewData(state.selectedAgentTelemetry, result.data)) changed.add(result.key);
          state.selectedAgentTelemetry = Array.isArray(result.data) ? result.data : [];
          state.selectedAgentTelemetryId = selectedAgentId;
        }
      } else if (result.key === "agentUpdates") {
        if (!Array.isArray(result.data)) { failed.push(result); continue; }
        if (!sameViewData(state.agentUpdates, result.data)) changed.add(result.key);
        state.agentUpdates = result.data;
        // The response contains *all* active jobs, even outside the history limit.
        // Handoff to server state on every page, including after history is cleared.
        for (const [id, pending] of queuedUpdates) {
          if (state.agentUpdateRequests[id] === pending && pending.authEpoch === authEpoch) {
            delete state.agentUpdateRequests[id];
            changed.add(result.key);
          }
        }
      } else if (result.key === "settlementNote") {
        if (!state.settlementNoteLoaded) state.settlementNoteError = "";
        state.settlementNoteLoaded = true;
        if (!state.settlementNoteDirty && !state.settlementNoteSaving) {
          const incoming = result.data && typeof result.data === "object"
            ? result.data
            : { settlement_at: null, legacy_note: null, updated_at: null, updated_by: null, revision: 0 };
          const incomingRevision = Number(incoming.revision) || 0;
          const currentRevision = Number(state.settlementNote?.revision) || 0;
          if (incomingRevision >= currentRevision) state.settlementNote = incoming;
        }
      } else {
        if (!sameViewData(state[result.key], result.data)) changed.add(result.key);
        state[result.key] = result.data;
      }
    }
    const hashrateFailure = failed.find((result) => result.key === "hashrateHistory");
    if (hashrateFailure) state.hashrateHistoryError = hashrateFailure.error?.message || "算力历史读取失败";
    for (const result of failed) console.warn(`${result.key} refresh failed`, result.error);
    renderAll("catalog", state.renderedEpoch === authEpoch ? changed : null);
    state.renderedEpoch = authEpoch;
    if (changed.has("commands") || changed.has("agentUpdates") || changed.has("agentReleases")
        || changed.has("flightSheets") || changed.has("minerScripts") || changed.has("minerPackages")) {
      refreshSelectedAgentDrawer(true);
    } else if (changed.has("selectedAgentTelemetry") && state.deviceDetailTab === "overview"
        && state.selectedAgent?.id === selectedAgentId && telemetryRequestId === state.deviceTelemetryRequestId) {
      drawTelemetry(state.selectedAgentTelemetry);
    }
    state.showSyncStatus?.(false, !summaryResult.ok || failed.length > 0);
    if (workloadRefreshDue()) refreshWorkloadSummary();
    if (!silent && failed.length) toast(`部分数据刷新失败（${failed.length} 项），设备状态已更新`, "error");
    return true;
  } catch (error) {
    if (refreshId === state.refreshId && !controller.signal.aborted) {
      state.showSyncStatus?.(true);
      if (!silent) toast(error.message, "error");
    }
    return false;
  } finally {
    if (refreshId === state.refreshId) {
      state.refreshing = false;
      state.refreshController = null;
      $("#refreshButton").classList.remove("spinning");
      $("#refreshButton").removeAttribute("aria-busy");
    }
  }
}

// JSON responses have no cyclic references. Compare catalogue data in place so a
// heartbeat needn't tear down an open menu, chart cursor or search result.
function sameViewData(left, right, depth = 0) {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object" || depth > 24) return false;
  if (Array.isArray(left)) {
    return Array.isArray(right) && left.length === right.length
      && left.every((item, i) => sameViewData(item, right[i], depth + 1));
  }
  if (Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) =>
    Object.prototype.hasOwnProperty.call(right, key) && sameViewData(left[key], right[key], depth + 1));
}

// The first response updates the visible live view. The follow-up response
// updates only its changed dependencies. Page entry always paints current state.
// An explicit full render (including logout) clears even the hidden views.
function renderAll(phase = "all", changed = null) {
  const full = phase === "all";
  const live = phase !== "catalog";
  const included = page => full || state.page === page;
  const dirty = (...keys) => !changed || keys.some(key => changed.has(key));
  if (live) {
    if (included("dashboard")) {
      renderSummary();
      state.renderPearlEstimate?.();
    }
    if (included("devices")) renderDevices();
    if (included("access")) renderControllerStatus();
    else {
      const version = $("#controllerVersion");
      const label = "控制端 v" + (state.summary?.controller?.version || "—");
      if (version && label !== version.textContent) version.textContent = label;
    }
    const badge = $("#deviceBadge");
    if (badge.textContent !== String(state.agents.length)) badge.textContent = state.agents.length;
  }
  if (phase === "live") return;
  if (included("dashboard") && dirty("hashrateHistory")) renderHashrateHistory();
  if (included("workload")) {
    renderWorkloadFilterOptions();
    renderWorkloadSettlementNote();
  }
  if (included("devices") && !live && dirty("agentReleases", "agentUpdates", "commands", "flightSheets")) {
    renderDevices();
  }
  if (included("access") && dirty("users")) renderUsers();
  if (included("wallets") && dirty("wallets")) renderWallets();
  if (included("pools") && dirty("pools")) renderPools();
  const softwareChanged = dirty("minerPackages", "minerScripts", "managedMiners", "minerAdapters");
  if (included("miners") && (softwareChanged || dirty("flightSheets"))) renderMinerPackages();
  if (included("agentReleases")) {
    if (dirty("agentReleases", "agentUpdates")) renderAgentReleases();
    if (dirty("agentUpdates", "agentReleases", "commands", "agents")) renderAgentUpdates();
  }
  if (included("flights") && (softwareChanged || dirty("flightSheets", "pools", "wallets"))) renderFlightSheets();
  if (phase === "page") return;

  // Editors live outside the page containers and may be open above any view.
  if (full || dirty("minerAdapters", "managedMiners")) populateMinerPackageManagedTypeSelect();
  if (full || dirty("minerPackageLimits")) renderMinerPackageLimits();
  if (full || dirty("pools", "wallets")) populateSavedPoolSelectors();
  if (full || softwareChanged || $("#flightDialog").open) updateFlightEditorChoices(softwareChanged);
  if ($("#deployDialog").open) syncDeploySelection();
  if ($("#flightBatchApplyDialog").open) syncFlightBatchApplySelection();
  state.controllerNodeBatch?.sync?.();
}

function updateFlightEditorChoices(softwareChanged) {

  // A background catalogue refresh can add releases, but must never resubmit or
  // silently replace a pinned algorithm, reset either draft, or unlock a shared version.
  for (const prefix of ["flight", "flightSecondary"]) {
    const fields = managedLegElements(prefix);
    const previousChoice = fields.type.value;
    if (softwareChanged) populateManagedMinerTypeSelect(prefix);
    if (!$("#flightDialog").open || !fields.type.value.startsWith("imported-")
        || (prefix === "flightSecondary" && !$("#flightSecondaryEnabled").checked)) continue;
    if (previousChoice.startsWith("imported-empty-") && previousChoice !== fields.type.value) {
      syncManagedLeg(prefix, {resetVersion:true});
      continue;
    }
    const adapter = importedByProfile(previousChoice);
    if (adapter && !state.flightHistoricalReadOnly && adapter.script_sha256 === fields.type.dataset.scriptSha
        && fields.version.value === versionChoice(adapter) && document.activeElement !== fields.version) {
      const locked = prefix === "flightSecondary" && usesIntegratedSrbDual();
      const choices = locked ? integratedScriptChoices(importedByProfile($("#flightMinerType").value))
        : importedMinerVersions().filter(row => row.script_key === adapter.script_key);
      const options = scriptReleaseOptions(choices);
      if (options !== fields.version.dataset.renderedVersions) {
        fields.version.innerHTML = options;
        fields.version.dataset.renderedVersions = options;
        fields.version.value = versionChoice(adapter);
        fields.version.disabled = locked || choices.every(v => versionChoice(v) === fields.version.value);
      }
    }
    renderManagedVersionCompatibility(prefix);
  }
}

function normalizeGatePair(input) {
  const parts = String(input ?? "").trim().split(/\s*[_/-]\s*/);
  if (parts.length === 1) parts.push("USDT");
  if (parts.length !== 2 || parts.some(part => !/^[a-zA-Z0-9]{1,24}$/.test(part))) return "";
  const [base, quote] = parts.map(part => part.toUpperCase());
  return base === quote ? "" : base + "_" + quote;
}

async function loadGateSpot(pair, signal) {
  const quote = await api("/api/market/gate/spot?currency_pair=" + encodeURIComponent(pair), {
    signal, timeoutMs: 6000, cache: "no-store",
  });
  // Keep the decimal strings from Gate, including very small prices and trailing zeros.
  const price = value => typeof value === "string" && value.length <= 64
    && /^\d+(?:\.\d+)?$/.test(value) && /[1-9]/.test(value);
  if (quote?.currency_pair !== pair || typeof quote.stale !== "boolean"
      || !Number.isFinite(Date.parse(quote.fetched_at)) || !price(quote.last)
      || [quote.highest_bid, quote.lowest_ask].some(value => value !== null && !price(value))) {
    throw new Error("行情数据无效");
  }
  return quote;
}

function installGateSpot() {
  const pearl = installPearlEstimate();
  const card = $("#gateSpotCard");
  const dialog = $("#gateSpotDialog");
  const input = $("#gateSpotInput");
  const error = $("#gateSpotError");
  const save = $("#gateSpotSave");
  const clock = $("#gateSpotTime");
  const defaultPair = "PEARL_USDT";
  const presets = $$("[data-spot-pair]", dialog);
  let owner = "", pair = defaultPair;
  let timer = null, poll = null, validation = null;

  function render(quote, message = "") {
    $("#gateSpotPair").textContent = pair.replace("_", "/");
    $("#gateSpotLink").href = "https://www.gate.com/zh/trade/" + pair;
    for (const [id, field] of [["Last", "last"], ["Bid", "highest_bid"], ["Ask", "lowest_ask"]]) {
      const value = quote?.[field];
      const node = $("#gateSpot" + id);
      node.textContent = value ?? "—";
      node.classList.toggle("missing", !value);
      node.classList.toggle("long-price", value?.length > 11);
    }
    card.dataset.state = quote ? (quote.stale ? "stale" : "live") : (message ? "error" : "loading");
    const time = quote && new Date(quote.fetched_at);
    clock.textContent = time ? (quote.stale ? "已过期 · " : "") + time.toLocaleTimeString("zh-CN", {hour12:false})
      : message || "读取中";
    clock.title = time ? "最近获取 " + time.toLocaleString("zh-CN", {hour12:false}) : clock.textContent;
    if (pair === defaultPair) pearl.setQuote(quote);
  }

  function active() {
    return state.token && state.user && state.page === "dashboard" && !document.hidden
      && !$("#appView").classList.contains("hidden");
  }

  async function refresh() {
    if (!active()) return;
    pearl.tick(pair !== defaultPair);
    if (poll || validation) return;
    const request = poll = new AbortController();
    try {
      const quote = await loadGateSpot(pair, request.signal);
      if (poll === request && active()) render(quote);
    } catch (err) {
      // Only the server can vouch for the age of a cached quote.
      if (poll === request && active()) render(null, err.status === 404 ? "交易对不存在" : "行情暂不可用");
    } finally {
      if (poll === request) poll = null;
    }
  }

  function setValidating(busy) {
    save.disabled = input.disabled = busy;
    for (const button of presets) button.disabled = busy;
    save.textContent = busy ? "核对中…" : "保存";
  }

  function cancelValidation() {
    validation?.abort();
    validation = null;
    setValidating(false);
  }

  function stop() {
    pearl.stop();
    clearInterval(timer);
    timer = null;
    poll?.abort();
    poll = null;
    cancelValidation();
  }

  function sync() {
    const key = state.user && state.token ? "rigpilot_gate_spot_v1:" + (state.user.id || state.user.username) : "";
    if (owner !== key) {
      stop();
      if (dialog.open) dialog.close();
      owner = key;
      pair = defaultPair;
      try {
        if (key) pair = normalizeGatePair(localStorage.getItem(key)) || defaultPair;
      } catch { /* Private browsing can disable storage. */ }
    }
    if (!active()) {
      stop();
      render(null);
    } else if (timer === null) {
      render(null);
      timer = setInterval(refresh, 5000);
      refresh();
    }
  }

  $("#gateSpotSettings").addEventListener("click", () => {
    error.textContent = "";
    input.value = pair.replace("_", "/");
    dialog.showModal();
    input.select();
  });
  input.addEventListener("input", () => { error.textContent = ""; });
  for (const button of presets) button.addEventListener("click", () => {
    input.value = button.dataset.spotPair.replace("_", "/");
    error.textContent = "";
    input.focus();
  });
  dialog.addEventListener("close", cancelValidation);
  $("#gateSpotForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (validation || !active()) return;
    const candidate = normalizeGatePair(input.value);
    if (!candidate) {
      error.textContent = "请输入有效交易对，例如 BTC/USDT。";
      input.focus();
      return;
    }
    error.textContent = "";
    const request = validation = new AbortController();
    setValidating(true);
    try {
      const quote = await loadGateSpot(candidate, request.signal);
      if (validation !== request || !active() || !dialog.open) return;
      poll?.abort();
      poll = null;
      pair = candidate;
      render(quote);
      if (pair !== defaultPair) pearl.tick(true);
      dialog.close();
      try { localStorage.setItem(owner, pair); }
      catch { toast("已切换交易对，但浏览器无法保存，下次登录需重新设置。", "error"); }
    } catch (err) {
      if (validation !== request || !dialog.open) return;
      error.textContent = [404, 422].includes(err.status)
        ? "Gate 未找到该现货交易对，请核对币种和计价币。"
        : "暂时无法核对 Gate 行情，已保留原交易对。请稍后重试。";
    } finally {
      if (validation === request) {
        validation = null;
        setValidating(false);
      }
    }
  });
  state.syncGateSpot = sync;
  $("#refreshButton").addEventListener("click", refresh);
  document.addEventListener("visibilitychange", sync);
  sync();
}

// Workload groups identify owners. Their historical weighted totals are not hashrates.
function pearlOwnerHashrate(agents, selection, assignments) {
  const members = new Set();
  let total = 0, reporting = 0;
  for (const agent of agents) {
    const id = workloadOwnerAgentId(agent?.id);
    if (!id || members.has(id)) continue;
    const owner = assignments.get(id);
    const key = owner ? "owner:" + owner.id : "agent:" + id;
    if (selection !== "all" && selection !== key) continue;
    members.add(id);
    if (!overviewFreshOnlineAgent(agent)) continue;
    const status = miningStatusForAgent(agent);
    if (!status || status.configured === false) continue;
    const display = miningDisplayState(status, agent);
    if (!["running", "active", "degraded", "running_zero_hashrate", "running_partial_hashrate"].includes(display)) continue;
    const details = miningHashrateDetails(status);
    const seen = new Set();
    for (const [index, detail] of details.entries()) {
      const role = miningHashrateRole(detail, index);
      if (details.length > 1 && ["total", "aggregate", "all"].includes(role)) continue;
      if (display === "degraded" && !status.running_roles?.includes(role)) continue;
      // A secondary miner with no coin identity must never inherit the primary coin.
      const leg = role === "primary" || role === "secondary" ? status[role] : null;
      const fallback = role === "primary" || (details.length === 1 && role !== "secondary");
      const coin = detail.coin || leg?.coin || (fallback ? status.coin : "");
      if (workloadCanonicalCoin(coin) !== "PEARL" || seen.has(role)) continue;
      if (!miningHashrateDetailIsFresh(status, detail, agent)) continue;
      const hps = hashrateToHps(miningHashrateObservedValue(detail.hashrate), detail.hashrate_unit || status.hashrate_unit);
      if (!Number.isFinite(hps) || hps < 0) continue;
      seen.add(role);
      total += hps;
    }
    if (seen.size) reporting++;
  }
  return {hps: reporting && Number.isFinite(total) ? total : null, reporting, members: members.size};
}

function pearlEstimates(hps, perPhDay, feeRate, price, fx) {
  const valid = n => Number.isFinite(n) && n >= 0;
  const daily = valid(hps) && valid(perPhDay) ? hps / 1e15 * perPhDay : null;
  const canPrice = valid(price) && price > 0;
  const canConvert = canPrice && valid(fx) && fx > 0;
  return [1 / 24, 1, 7, 30].map(days => {
    const gross = valid(daily) ? daily * days : null;
    if (!valid(gross) || !valid(feeRate) || feeRate > 1) return {fee:null, net:null, usd:null, cny:null};
    const fee = gross * feeRate;
    const net = gross - fee;
    const usd = canPrice ? net * price : null;
    const cny = canConvert ? usd * fx : null;
    return {fee, net, usd: valid(usd) ? usd : null, cny: valid(cny) ? cny : null};
  });
}

function installPearlEstimate() {
  const root = $("#pearlCalculator");
  const owner = $("#pearlOwner"), basis = $("#pearlWindow");
  const modes = $$("[data-pearl-mode]", root);
  const rows = $$("tbody tr", root);
  const headings = $$("thead th", root);
  for (const row of rows) {
    for (const cell of row.querySelectorAll("td")) {
      cell.dataset.column = headings[cell.cellIndex].textContent.trim();
    }
  }
  const format = (amount, digits = 6, minimum = 0) => {
    if (!Number.isFinite(amount)) return "—";
    if (amount > 0 && amount < 10 ** -digits) return "<" + (10 ** -digits).toFixed(digits);
    return amount.toLocaleString("zh-CN", {minimumFractionDigits:minimum, maximumFractionDigits:digits});
  };
  let session = null, scope = "all", mode = "pplns", optionsKey = "";
  let pool = null, quote = null, quoteAt = 0, quoteRequest = null;
  let poolRequest = null, nextPool = 0, nextOwners = 0;
  const beijing = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", month:"2-digit", day:"2-digit",
    hour:"2-digit", minute:"2-digit", hourCycle:"h23",
  });

  function describeBasis(output, fee) {
    const key = basis.value;
    const current = key === "0";
    const stats = pool?.windows?.[key];
    const values = pool?.yields?.[key];
    const source = !Number.isFinite(output) ? "暂无产出数据"
      : mode === "pps" && stats?.pps_source === "subsidy" ? "补贴产出"
      : current ? "当前理论值" : mode === "pps" ? "窗口理论值" : "矿池实际产出";
    const hasBlocks = !current && Number.isSafeInteger(stats?.blocks) && stats.blocks >= 0;
    const period = !current && Number.isFinite(stats?.from) && Number.isFinite(stats?.to)
      ? beijing.format(stats.from * 1000) + " – " + beijing.format(stats.to * 1000) + "（北京时间）" : "";
    let explanation = "";
    let warn = false;
    if (pool && !Number.isFinite(output)) {
      explanation = "统计数据不完整，暂不估算。";
      warn = true;
    } else if (stats?.zero_filled) {
      explanation = "统计存在缺口，矿池以零补齐，结果仅供参考。";
      warn = true;
    } else if (mode === "pplns" && !current && output === 0) {
      explanation = hasBlocks && stats.blocks === 0 && stats.complete === true
        ? "这段时间矿池未出块，按该窗口折算为 0。可切换 PPS 或其他时段对照。"
        : "该时段上报产出为 0，无法确认出块情况。";
      warn = true;
    } else if (current && Number.isFinite(output) && values.pplns === values.pps
        && Number.isFinite(fee) && Number.isFinite(pool.fees.pplns) && Number.isFinite(pool.fees.pps)
        && format(pool.fees.pplns * 100, 4) === format(pool.fees.pps * 100, 4)) {
      explanation = "两种模式的单位产出相同，费率显示一致。可切换历史时段对照。";
    } else if (mode === "pps" && !current && Number.isFinite(output)) {
      explanation = "按 PPS 产出和公开参考费率估算，不直接按出块数计算。";
    }
    const strip = $("#pearlBasis");
    strip.dataset.mode = mode;
    strip.dataset.warn = String(warn);
    const fields = {
      pearlSource: mode.toUpperCase() + " · " + source, pearlPeriod: period,
      pearlBlocks: hasBlocks ? "矿池出块 " + stats.blocks + " 块" : "", pearlExplanation: explanation,
    };
    for (const [id, text] of Object.entries(fields)) {
      const node = $("#" + id);
      if (node.textContent !== text) node.textContent = text;
    }
  }

  function updateOwners(assignments, ready) {
    const choices = [["all", "全部设备"]];
    if (ready) {
      for (const group of state.workloadOwners.groups) choices.push(["owner:" + group.id, group.name]);
      for (const agent of state.agents) {
        if (!assignments.has(agent.id)) choices.push(["agent:" + agent.id, "未分组 · " + agent.name]);
      }
    }
    const missing = !choices.some(([key]) => key === scope);
    if (missing) choices.unshift([scope, ready ? "归属已变更，请重选" : "归属待读取"]);
    const signature = JSON.stringify(choices);
    if (signature !== optionsKey) {
      optionsKey = signature;
      owner.replaceChildren(...choices.map(([value, label]) => {
        const option = document.createElement("option");
        option.textContent = label;
        option.value = value;
        return option;
      }));
    }
    owner.value = scope;
    owner.title = owner.selectedOptions[0]?.textContent || "";
    owner.disabled = !ready;
    return missing;
  }

  function render() {
    if (!session) return;
    const ready = state.workloadOwnersLoaded && state.workloadOwnersUser === state.user?.username;
    const assignments = ready ? workloadOwnerAssignments() : new Map();
    const missing = updateOwners(assignments, ready);
    const rate = pearlOwnerHashrate(missing ? [] : state.agents, scope, assignments);
    const output = pool?.yields?.[basis.value]?.[mode];
    const fee = pool?.fees?.[mode];
    describeBasis(output, fee);
    const fx = pool?.usd_cny;
    const fresh = quote && !quote.stale && Date.now() - quoteAt < 15000;
    const price = fresh ? Number(quote.last) : null;
    $("#pearlRate").textContent = rate.hps >= 1e15
      ? format(rate.hps / 1e15) + " PH/s" : formatHashrateAmount(rate.hps);
    $("#pearlReporting").textContent = missing ? "等待选择归属" : rate.reporting + " / " + rate.members + " 台有效上报";
    $("#pearlYield").textContent = Number.isFinite(output) ? format(output) + " PRL" : "—";
    $("#pearlFee").textContent = (mode === "pps" ? "参考费率 " : "矿池费率 ")
      + (Number.isFinite(fee) ? format(fee * 100, 4) + "%" : "—");
    $("#pearlPrice").textContent = fresh ? quote.last : "—";
    $("#pearlFx").textContent = format(fx);
    $("#pearlUpdated").textContent = pool
      ? new Date(pool.fetched_at).toLocaleTimeString("zh-CN", {hour12:false}) : "";
    const notices = [];
    if (!ready && !state.workloadOwnersBusy) notices.push("归属暂不可用");
    if (ready && state.workloadOwnerError && scope !== "all") notices.push("按上次载入的归属估算");
    if (missing && ready) notices.push("原归属已变更，请重新选择");
    else if (!missing && rate.hps == null) notices.push("暂无有效 PEARL 算力");
    if (pool?.stale) notices.push("矿池数据已过期，使用最近缓存");
    if (!pool) notices.push(poolRequest ? "正在读取矿池数据" : "矿池数据暂不可用");
    else if (!Number.isFinite(output) || !Number.isFinite(fee)) notices.push("当前时段的产出或费率缺失");
    else if (!Number.isFinite(price) || price <= 0) notices.push("PEARL 行情暂不可用");
    else if (!Number.isFinite(fx) || fx <= 0) notices.push("汇率暂不可用");
    const note = notices.join(" · ");
    if ($("#pearlNotice").textContent !== note) $("#pearlNotice").textContent = note;
    const estimates = pearlEstimates(rate.hps, output, fee, price, fx);
    estimates.forEach(({fee, net, usd, cny}, i) => {
      [format(fee), format(net), format(usd, 2, 2), format(cny, 2, 2)].forEach((text, j) => {
        const cell = rows[i].cells[j + 1];
        if (cell.textContent !== text) cell.textContent = text;
        cell.classList.toggle("prl-missing", text === "—");
      });
    });
  }

  function select(nextMode) {
    mode = nextMode;
    for (const button of modes) button.setAttribute("aria-pressed", String(button.dataset.pearlMode === mode));
    render();
  }
  function save(nextMode) {
    scope = owner.value;
    select(nextMode);
    try { localStorage.setItem(session, JSON.stringify({scope, mode, window:basis.value, basisVersion:2})); }
    catch { toast("浏览器未保存本次估算选项", "error"); }
  }
  owner.addEventListener("change", () => save(mode));
  basis.addEventListener("change", () => save(mode));
  for (const button of modes) button.addEventListener("click", () => save(button.dataset.pearlMode));
  state.renderPearlEstimate = render;

  async function loadPool() {
    const request = poolRequest = new AbortController();
    try {
      const data = await api("/api/market/pearl/metrics?include_windows=true", {signal:request.signal, timeoutMs:7000, cache:"no-store"});
      if (poolRequest !== request) return;
      pool = data;
    } catch {
      if (poolRequest === request) pool = null;
    } finally {
      if (poolRequest === request) {
        poolRequest = null;
        nextPool = Date.now() + (!pool || pool.stale ? 10000 : 60000);
        render();
      }
    }
  }

  // Reuse the visible ticker when it is PEARL. Otherwise get PEARL independently.
  function setQuote(value) {
    quoteRequest?.abort();
    quoteRequest = null;
    quote = value?.currency_pair === "PEARL_USDT" ? value : null;
    quoteAt = Date.now();
    render();
  }
  async function loadPrice() {
    const request = quoteRequest = new AbortController();
    const value = await loadGateSpot("PEARL_USDT", request.signal).catch(() => null);
    if (quoteRequest === request) {
      quoteRequest = null;
      setQuote(value);
    }
  }

  function tick(separatePrice) {
    if (!session) {
      session = "rigpilot_pearl_estimate_v1:" + (state.user.id || state.user.username);
      let saved;
      try { saved = JSON.parse(localStorage.getItem(session) || "null"); } catch { /* Use defaults. */ }
      scope = typeof saved?.scope === "string" && /^(owner|agent):[A-Za-z0-9._:-]{1,128}$/.test(saved.scope)
        ? saved.scope : "all";
      // Older clients persisted "0" even when only the owner or mode changed.
      // Keep explicit historical choices and any new selection of current yield.
      basis.value = (["1","8","24"].includes(saved?.window) || (saved?.basisVersion === 2 && saved.window === "0"))
        ? saved.window : "24";
      nextOwners = Date.now() + 60000;
      select(saved?.mode === "pps" ? "pps" : "pplns");
    }
    if (Date.now() >= nextOwners && !state.workloadOwnersBusy && !state.workloadOwnerDraft) {
      nextOwners = Date.now() + 60000;
      loadWorkloadOwners({migrate:false});
    }
    if (!poolRequest && Date.now() >= nextPool) loadPool();
    if (separatePrice && !quoteRequest) loadPrice();
    render();
  }

  function stop() {
    session = null;
    poolRequest?.abort();
    quoteRequest?.abort();
    poolRequest = quoteRequest = pool = quote = null;
    nextPool = 0;
    optionsKey = "";
    owner.replaceChildren();
    owner.removeAttribute("title");
    for (const cell of $$("tbody td", root)) cell.textContent = "—";
    for (const key of ["Rate","Yield","Fee","Reporting","Price","Fx","Updated","Notice","Source","Period","Blocks","Explanation"]) $("#pearl" + key).textContent = "";
  }
  return {tick, stop, setQuote};
}

function renderSummary() {
  const total = state.summary.total || 0;
  $("#summaryTotal").textContent = total;
  $("#summaryOnline").textContent = state.summary.online || 0;
  $("#summaryNormalMining").textContent = state.summary.normal_mining || 0;
  $("#summaryAlerts").textContent = state.summary.alerts || 0;
  $("#summaryCommands").textContent = state.summary.active_commands || 0;
  const ratio = total ? Math.round((state.summary.online / total) * 100) : 0;
  $("#onlineRatio").textContent = `${state.summary.online || 0} / ${total} · ${ratio}% 可用`;
  renderOverviewAggregateSummary();
}

function hostMetricIcon(label) {
  const mark = {
    "CPU": "M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3M19 9h3m-3 6h3",
    "内存": "M3 6h18v11H3zM7 10v3m5-3v3m5-3v3M6 17v2m4-2v2m4-2v2m4-2v2",
    "交换空间": "M4 8h16l-4-4m4 12H4l4 4",
    "数据盘": "M3 13 6 4h12l3 9v7H3zM3 13h18M7 16.5h.5m3 0h.5",
    "实时接收": "M12 3v12l-5-5m5 5 5-5M4 15v5h16v-5",
    "实时发送": "M12 15V3l-5 5m5-5 5 5M4 15v5h16v-5",
  }[label];
  return mark ? `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${mark}"/></svg>` : "";
}

function controllerUsageCard(label, value, detail) {
  const numeric = Number(value);
  const valid = value != null && Number.isFinite(numeric) && numeric >= 0;
  return `<article class="controller-metric-card"><span>${hostMetricIcon(label)}${escapeHtml(label)}</span><strong>${valid ? escapeHtml(metric(numeric)) : "—"}</strong><div class="controller-usage-line"><i style="width:${valid ? clampPercent(numeric) : 0}%"></i></div><small>${escapeHtml(detail)}</small></article>`;
}

function controllerNetworkCard(label, value, direction) {
  const numeric = Number(value);
  const valid = value != null && Number.isFinite(numeric) && numeric >= 0;
  return `<article class="controller-metric-card network"><span>${hostMetricIcon(label)}${escapeHtml(label)}</span><strong>${valid ? `${escapeHtml(formatBytes(numeric))}/s` : "采样中"}</strong><small>${escapeHtml(direction)}</small></article>`;
}

function controllerStorageDetail(value, emptyLabel = "暂无数据") {
  if (!value || typeof value !== "object") return emptyLabel;
  const used = Number(value.used_bytes);
  const total = Number(value.total_bytes);
  if (!Number.isFinite(used) || !Number.isFinite(total)) return emptyLabel;
  if (total === 0) return "未配置";
  return `${formatBytes(used)} / ${formatBytes(total)}`;
}

function renderControllerStatus() {
  const controller = state.summary?.controller && typeof state.summary.controller === "object"
    ? state.summary.controller
    : {};
  const version = String(controller.version || "—");
  const versionElement = $("#controllerVersion");
  if (versionElement) versionElement.textContent = `控制端 v${version}`;
  const meta = $("#controllerStatusMeta");
  const collectedAt = Date.parse(controller.collected_at);
  if (meta) meta.textContent = Number.isFinite(collectedAt)
    ? `采样于 ${new Date(collectedAt).toLocaleTimeString("zh-CN", { hour12: false })}`
    : "等待采样";
  const grid = $("#controllerStatusGrid");
  if (!grid) return;
  const memory = controller.memory || {};
  const swap = controller.swap || {};
  const disk = controller.disk || {};
  const network = controller.network || {};
  const markup = [
    controllerUsageCard("CPU", controller.cpu_percent, "控制端实时占用"),
    controllerUsageCard("内存", memory.percent, controllerStorageDetail(memory)),
    controllerUsageCard("交换空间", swap.percent, controllerStorageDetail(swap)),
    controllerUsageCard("数据盘", disk.percent, controllerStorageDetail(disk)),
    controllerNetworkCard("实时接收", network.receive_bytes_per_second, "DOWNLOAD"),
    controllerNetworkCard("实时发送", network.send_bytes_per_second, "UPLOAD"),
  ].join("");
  if (grid.renderedMarkup !== markup) {
    grid.innerHTML = markup;
    grid.renderedMarkup = markup;
  }
}

const HASHRATE_CHART_COLOR_VARIABLES = [
  "--chart-series-1", "--chart-series-2", "--chart-series-3", "--chart-series-4",
  "--chart-series-5", "--chart-series-6", "--chart-series-7", "--chart-series-8",
];

function hashrateChartColors() {
  return HASHRATE_CHART_COLOR_VARIABLES.map((variable, index) => (
    themeColor(variable, ["#c9f24d", "#6da7ff", "#f4b85d", "#53d890", "#d58bff", "#f06c69", "#61d7d0", "#f59ec4"][index])
  ));
}

function hashrateHistorySeriesLabel(series) {
  if (series?.coin && series.coin !== "UNKNOWN") return String(series.coin);
  return ["未知币种", series?.algorithm, series?.agent_id?.slice(0, 8)].filter(Boolean).join(" · ");
}

function hashrateHistoryPoints(series) {
  const samples = (Array.isArray(series?.points) ? series.points : [])
    .map((point) => ({ point, timestamp: Date.parse(point?.timestamp) }))
    .filter((sample) => Number.isFinite(sample.timestamp))
    .sort((left, right) => left.timestamp - right.timestamp);
  let gapBefore = false;
  return samples.reduce((points, { point, timestamp }) => {
    const raw = Object.prototype.hasOwnProperty.call(point, "value") ? point.value : point.hashrate;
    const value = raw === null || raw === undefined || typeof raw === "boolean"
      || typeof raw === "string" && !raw.trim() ? NaN : Number(raw);
    if (!Number.isFinite(value) || value < 0) { gapBefore = true; return points; }
    points.push({ timestamp, value, agentCount: Number(point.agent_count), gapBefore });
    gapBefore = false;
    return points;
  }, []);
}

function hashrateHistorySegments(points, gapMilliseconds) {
  const sorted = [...points].sort((left, right) => left.timestamp - right.timestamp);
  return sorted.reduce((segments, point) => {
    const current = segments[segments.length - 1];
    const previous = current?.[current.length - 1];
    if (!current || point.gapBefore || (previous && point.timestamp - previous.timestamp > gapMilliseconds)) {
      segments.push([point]);
    } else {
      current.push(point);
    }
    return segments;
  }, []);
}

function renderHashrateHistory() {
  const container = $("#hashrateHistoryChart");
  const meta = $("#hashrateHistoryMeta");
  if (!container || !meta) return;
  if (state.hashrateHistoryError) {
    meta.textContent = "暂时无法读取";
    container.innerHTML = '<div class="hashrate-history-state is-error"><strong>算力历史加载失败</strong><span>'
      + escapeHtml(state.hashrateHistoryError)
      + "；可稍后点击右上角刷新重试。</span></div>";
    return;
  }
  const document = state.hashrateHistory && typeof state.hashrateHistory === "object" ? state.hashrateHistory : {};
  const series = (Array.isArray(document.series) ? document.series : [])
    .map((item) => ({ item, points: hashrateHistoryPoints(item) }))
    .filter((entry) => entry.points.length);
  const hours = Number(document.hours) || 24;
  const bucketMinutes = Number(document.bucket_minutes) || 5;
  meta.textContent = hours + " 小时 · 每 " + bucketMinutes + " 分钟 · " + series.length + " 条序列";
  if (!series.length) {
    container.innerHTML = '<div class="hashrate-history-state"><strong>过去 24 小时暂无算力数据</strong><span>设备开始挖矿并上报实时统计后，这里会按币种汇总绘制。</span></div>';
    return;
  }

  renderHashrateSeries(container, document);
}

function renderHashrateSeries(container, history) {
  const series = (Array.isArray(history.series) ? history.series : [])
    .filter((item) => item && typeof item === "object")
    .map((item) => ({ item, points: hashrateHistoryPoints(item) }));
  const allPoints = series.flatMap((entry) => entry.points);
  const hours = Number(history.hours) > 0 ? Number(history.hours) : 24;
  const bucketMinutes = Number(history.bucket_minutes) > 0 ? Number(history.bucket_minutes) : 5;
  const declaredFrom = Date.parse(history.from), declaredTo = Date.parse(history.to);
  const from = Number.isFinite(declaredFrom) ? declaredFrom : Math.min(...allPoints.map((point) => point.timestamp));
  const toCandidate = Number.isFinite(declaredTo) ? declaredTo : Math.max(...allPoints.map((point) => point.timestamp));
  const to = toCandidate > from ? toCandidate : from + hours * 60 * 60 * 1000;
  const width = 1000, height = 150;
  const gapMilliseconds = bucketMinutes * 60 * 1000 * 1.75;
  const timeLabel = (value) => new Date(value).toLocaleString("zh-CN", {
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const colors = hashrateChartColors();
  const timeline = [0, .25, .5, .75, 1].map(fraction => {
    const label = timeLabel(from + (to - from) * fraction);
    return `<span>${escapeHtml(label)}</span>`;
  }).join("");
  const cards = series.map((entry, index) => {
    const label = hashrateHistorySeriesLabel(entry.item), unit = entry.item.unit || "H/s";
    const color = colors[index % colors.length];
    if (!entry.points.length) return `<section class="hashrate-series-card"><header><span><i style="background:${color}"></i><strong>${escapeHtml(label)}</strong></span><b>—</b></header><div class="device-hashrate-empty">此币种暂无有效算力采样</div></section>`;
    const actualMaximum = Math.max(...entry.points.map((point) => point.value));
    // Share the same headroom with the pointer and keyboard readout.
    const maximumValue = actualMaximum * 1.12;
    entry.axisMaximum = maximumValue || 1;
    const fillId = `history-fill-${container.id === "hashrateHistoryChart" ? "fleet" : "device"}-${index}`;
    const last = entry.points[entry.points.length - 1];
    const marker = last.timestamp >= from && last.timestamp <= to
      ? `<i aria-hidden="true" class="history-latest" style="color:${color};left:${100 * (last.timestamp - from) / (to - from)}%;top:${100 * (1 - last.value / entry.axisMaximum)}%"></i>` : "";
    const lines = hashrateHistorySegments(entry.points, gapMilliseconds).map((segment) => {
      const positions = segment.map((point) => ({
        x: Math.max(0, Math.min(width, ((point.timestamp - from) / (to - from)) * width)),
        y: height - (point.value / entry.axisMaximum) * height,
      }));
      if (positions.length === 1) return `<circle class="hashrate-history-point" style="fill:${color}" cx="${positions[0].x.toFixed(2)}" cy="${positions[0].y.toFixed(2)}" r="3"/>`;
      const points = positions.map(point => point.x.toFixed(2) + "," + point.y.toFixed(2)).join(" ");
      const firstX = positions[0].x.toFixed(2);
      const lastX = positions[positions.length - 1].x.toFixed(2);
      // Close each sampled stretch separately. Gaps must stay empty.
      return `<polygon points="${firstX},${height} ${points} ${lastX},${height}" fill="url(#${fillId})"/>
        <polyline class="hashrate-history-line" style="stroke:${color}" points="${points}"/>`;
    }).join("");
    return `<section class="hashrate-series-card"><header><span><i style="background:${color}"></i><strong>${escapeHtml(label)}</strong></span><b>${escapeHtml(formatHashrateAmount(last.value, unit))}</b></header>
      <div class="hashrate-history-axis-label"><span>算力 (${escapeHtml(unit)}) · 最高 ${escapeHtml(formatHashrateAmount(actualMaximum, unit))}</span><span>时间</span></div>
      <div class="hashrate-history-plot"><div class="hashrate-history-y"><span>${escapeHtml(formatHashrateAmount(maximumValue, unit))}</span><span>${escapeHtml(formatHashrateAmount(maximumValue / 2, unit))}</span><span>${escapeHtml(formatHashrateAmount(0, unit))}</span></div>
      <div class="hashrate-history-canvas"><svg class="hashrate-history-svg" data-series-index="${index}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="${escapeHtml(label)} 过去 ${hours} 小时算力，左右方向键查看采样" tabindex="0">
      <defs><linearGradient id="${fillId}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="${height}"><stop stop-color="${color}" stop-opacity=".27"/><stop offset="1" stop-color="${color}" stop-opacity=".01"/></linearGradient></defs>
      <line x1="0" y1="0" x2="${width}" y2="0"/><line x1="0" y1="${height / 2}" x2="${width}" y2="${height / 2}"/><line x1="0" y1="${height}" x2="${width}" y2="${height}"/>${lines}
      <line class="hashrate-history-hover-line" x1="0" y1="0" x2="0" y2="${height}" visibility="hidden"/><circle class="hashrate-history-hover-point" cx="0" cy="0" r="4" visibility="hidden"/></svg>${marker}<div class="hashrate-history-tooltip" role="status" hidden></div></div></div>
      <div class="hashrate-history-time">${timeline}</div></section>`;
  }).join("");
  container.innerHTML = '<div class="hashrate-series-grid">' + cards + '</div>';
  bindHashrateHistoryHover(container, series, { from, to, width, height, colors });
}

function bindHashrateHistoryHover(container, series, { from, to, width, height, colors }) {
  container.querySelectorAll(".hashrate-history-svg").forEach((svg) => {
    const index = Number(svg.dataset.seriesIndex), entry = series[index];
    const canvas = svg.closest(".hashrate-history-canvas");
    const tooltip = canvas?.querySelector(".hashrate-history-tooltip");
    const line = svg.querySelector(".hashrate-history-hover-line"), dot = svg.querySelector(".hashrate-history-hover-point");
    if (!entry?.points.length || !canvas || !tooltip || !line || !dot) return;
    const maximum = entry.axisMaximum;
    let selected = entry.points.length - 1;
    const hide = () => {
      cancelPointer();
      tooltip.hidden = true;
      line.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden");
    };
    const show = (point) => {
      const bounds = canvas.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const x = Math.max(0, Math.min(width, ((point.timestamp - from) / (to - from)) * width));
      const y = height - (point.value / maximum) * height;
      line.setAttribute("x1", x.toFixed(2)); line.setAttribute("x2", x.toFixed(2)); line.setAttribute("visibility", "visible");
      dot.setAttribute("cx", x.toFixed(2)); dot.setAttribute("cy", y.toFixed(2)); dot.setAttribute("style", "fill:" + colors[index % colors.length]); dot.setAttribute("visibility", "visible");
      const time = new Date(point.timestamp).toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
      tooltip.innerHTML = `<strong>${escapeHtml(hashrateHistorySeriesLabel(entry.item))}</strong><span>${escapeHtml(time)}</span><b>${escapeHtml(formatHashrateAmount(point.value, entry.item.unit || "H/s"))}</b>`;
      tooltip.hidden = false;
      const tooltipBounds = tooltip.getBoundingClientRect();
      const px = x / width * bounds.width, py = y / height * bounds.height;
      tooltip.style.left = Math.max(6, Math.min(bounds.width - tooltipBounds.width - 6, px - tooltipBounds.width / 2)) + "px";
      tooltip.style.top = Math.max(6, Math.min(bounds.height - tooltipBounds.height - 6, py >= tooltipBounds.height + 12 ? py - tooltipBounds.height - 9 : py + 9)) + "px";
    };
    // Schedule at most one pointer read per frame, and leave keyboard navigation immediate.
    let pending = 0, clientX = 0;
    const cancelPointer = () => {
      if (pending) cancelAnimationFrame(pending);
      pending = 0;
    };
    const pick = () => {
      pending = 0;
      if (!svg.isConnected) return;
      const bounds = svg.getBoundingClientRect();
      if (!bounds.width) return;
      const target = from + Math.max(0, Math.min(1, (clientX - bounds.left) / bounds.width)) * (to - from);
      let lo = 0, hi = entry.points.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (entry.points[mid].timestamp < target) lo = mid + 1;
        else hi = mid;
      }
      const closest = lo && target - entry.points[lo-1].timestamp <= entry.points[lo].timestamp - target ? lo - 1 : lo;
      if (selected === closest && !tooltip.hidden) return;
      selected = closest;
      show(entry.points[selected]);
    };
    const pointer = (event) => {
      clientX = event.clientX;
      if (!pending) pending = requestAnimationFrame(pick);
    };
    svg.addEventListener("pointerenter", pointer);
    svg.addEventListener("pointermove", pointer);
    svg.addEventListener("pointerdown", (event) => {
      pointer(event);
      svg.focus({preventScroll:true});
    });
    svg.addEventListener("pointercancel", hide);
    svg.addEventListener("pointerleave", (event) => { if (event.pointerType !== "touch") hide(); });
    svg.addEventListener("focus", () => { if (!pending) show(entry.points[selected]); });
    svg.addEventListener("blur", hide);
    svg.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !tooltip.hidden) {
        event.preventDefault();
        hide();
        return;
      }
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      cancelPointer();

      event.preventDefault();
      selected = event.key === "Home" ? 0 : event.key === "End" ? entry.points.length - 1
        : Math.max(0, Math.min(entry.points.length - 1, selected + (event.key === "ArrowLeft" ? -1 : 1)));
      show(entry.points[selected]);
    });
  });
}

const WORKLOAD_MAX_RANGE_MS = 14 * 24 * 60 * 60 * 1000;

function localDateTimeInputValue(value) {
  const date = value instanceof Date ? value : new Date(value);
  const pad = (part) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function applyWorkloadPresetRange(hours) {
  const to = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  const from = new Date(to.getTime() - hours * 3_600_000);
  const fromInput = $("#workloadFrom");
  const toInput = $("#workloadTo");
  if (fromInput) fromInput.value = localDateTimeInputValue(from);
  if (toInput) toInput.value = localDateTimeInputValue(to);
  return { from, to };
}

function setWorkloadPreset(hours, shouldFetch = true, followSettlement = false) {
  const numericHours = Number(hours);
  if (!Number.isFinite(numericHours) || numericHours <= 0 || numericHours > 336) return;
  state.workloadFollowSettlement = followSettlement;
  applyWorkloadPresetRange(numericHours);
  $$('[data-workload-preset]').forEach((button) => button.classList.toggle(
    "active",
    Number(button.dataset.workloadPreset) === numericHours,
  ));
  if (shouldFetch && state.page === "workload") refreshWorkloadSummary();
}

function savedSettlementRange(saved) {
  // Use the original instant for the API, even where the local clock repeats an hour.
  const start = new Date(saved);
  const end = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  const from = $("#workloadFrom");
  from.value = settlementLocalValue(saved);
  $("#workloadTo").value = localDateTimeInputValue(end);
  $$('[data-workload-preset]').forEach((button) => button.classList.remove("active"));
  if (!Number.isFinite(start.getTime())) throw new Error("已保存的结算时间无效，请重新设置或手动选择时间段");
  if (start >= end) throw new Error("结算后还没有完整的一分钟，请稍后查询或手动选择时间段");
  if (end - start > WORKLOAD_MAX_RANGE_MS) throw new Error("结算时间距今已超过 14 天，请手动选择 14 天内的时间段");
  return { from: start, to: end };
}

function workloadRangeForRequest() {
  const saved = state.workloadFollowSettlement && state.settlementNote?.settlement_at;
  if (state.workloadFollowSettlement && !saved && !state.settlementNoteLoaded && state.settlementNoteError) {
    throw new Error("未能读取结算时间，请稍后重试或选择时间段");
  }
  if (state.workloadFollowSettlement && !saved && !$("[data-workload-preset].active")) {
    setWorkloadPreset(24, false, true);
  }
  const presetHours = Number($("[data-workload-preset].active")?.dataset.workloadPreset);
  const { from, to } = saved ? savedSettlementRange(saved) : [24, 168, 336].includes(presetHours)
    ? applyWorkloadPresetRange(presetHours)
    : { from: new Date($("#workloadFrom")?.value || ""), to: new Date($("#workloadTo")?.value || "") };
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) {
    throw new Error("请选择有效的开始和结束时间");
  }
  if (from >= to) throw new Error("开始时间必须早于结束时间");
  if (to.getTime() - from.getTime() > WORKLOAD_MAX_RANGE_MS) {
    throw new Error("工作量查询时间最长为 14 天");
  }
  const query = new URLSearchParams({
    from: from.toISOString(),
    to: to.toISOString(),
    include_points: "false",
  });
  const agentId = $("#workloadAgent")?.value || "";
  if (agentId) query.set("agent_id", agentId);
  return { from, to, path: `/api/workload?${query.toString()}` };
}

function renderWorkloadFilterOptions() {
  const agentSelect = $("#workloadAgent");
  if (agentSelect) {
    const selected = agentSelect.value;
    const agents = [...state.agents].sort((left, right) => String(left.name || left.hostname || "").localeCompare(
      String(right.name || right.hostname || ""),
      "zh-CN",
    ));
    const signature = JSON.stringify(agents.map((agent) => [agent.id, agent.name || agent.hostname || agent.id]));
    if (agentSelect.dataset.agents !== signature) {
      agentSelect.innerHTML = '<option value="">全部设备</option>' + agents.map((agent) => (
        `<option value="${escapeHtml(agent.id)}">${escapeHtml(agent.name || agent.hostname || agent.id)}</option>`
      )).join("");
      agentSelect.dataset.agents = signature;
    }
    agentSelect.value = agents.some((agent) => agent.id === selected) ? selected : "";
  }

  renderWorkloadCoinControls();
  renderWorkloadOwnerControls();
}

const WORKLOAD_FOLD_HASHES = 1e9;
const WORKLOAD_COLORS = ["#9bc75b", "#6da7ff", "#f4b85d", "#ce8fe7", "#60cab9", "#ef8581"];

function workloadCanonicalCoin(value) {
  if (typeof value !== "string") return "";
  const coin = value.trim().toUpperCase();
  return /^[A-Z0-9._+-]{1,24}$/.test(coin) ? (coin === "PRL" ? "PEARL" : coin) : "";
}

function workloadWeightNumber(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const raw = String(value).trim();
  if (!raw || raw.length > 64 || !/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) return null;
  const numeric = Number(raw);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
}

function loadWorkloadPreferences() {
  const username = state.user?.username || "";
  if (!username || state.workloadPreferencesUser === username) return;
  const preferences = { mode: "multiple", coins: null, weights: {} };
  try {
    const stored = JSON.parse(localStorage.getItem(`rigpilot_workload_preferences_v1:${username}`) || "null");
    if (stored && typeof stored === "object" && !Array.isArray(stored)) {
      if (stored.mode === "single") preferences.mode = "single";
      if (Array.isArray(stored.coins)) {
        preferences.coins = [...new Set(stored.coins.map(workloadCanonicalCoin).filter(Boolean))].slice(0, 64);
      }
      if (stored.weights && typeof stored.weights === "object" && !Array.isArray(stored.weights)) {
        Object.entries(stored.weights).slice(0, 256).forEach(([key, value]) => {
          const coin = workloadCanonicalCoin(key);
          if (coin && workloadWeightNumber(value) !== null) preferences.weights[coin] = String(value);
        });
      }
    }
  } catch { /* A damaged or unavailable preference never implies a default weight. */ }
  if (preferences.mode === "single" && preferences.coins?.length > 1) preferences.coins = preferences.coins.slice(0, 1);
  state.workloadPreferences = preferences;
  state.workloadPreferencesUser = username;
  state.workloadPreferencesStorageError = false;
}

function persistWorkloadPreferences() {
  const username = state.user?.username || "";
  if (!username) return;
  const preferences = state.workloadPreferences;
  const weights = {};
  Object.entries(preferences.weights).forEach(([coin, value]) => {
    if (workloadWeightNumber(value) !== null) weights[coin] = String(value);
  });
  try {
    localStorage.setItem(`rigpilot_workload_preferences_v1:${username}`, JSON.stringify({
      mode: preferences.mode, coins: preferences.coins, weights,
    }));
    state.workloadPreferencesStorageError = false;
  } catch { state.workloadPreferencesStorageError = true; }
}

function supportedWorkloadCoins() {
  const data = state.workload || {};
  const preferences = state.workloadPreferences;
  const candidates = [
    ...(Array.isArray(data.supported_coins) ? data.supported_coins : []),
    ...(Array.isArray(data.available_coins) ? data.available_coins : []),
    ...(Array.isArray(data.series) ? data.series.map((item) => item?.coin) : []),
    ...Object.keys(data.fleet_totals_by_coin || data.fleet_totals || {}),
    ...(preferences.coins || []), ...Object.keys(preferences.weights),
  ];
  return [...new Set(candidates.map(workloadCanonicalCoin).filter(Boolean))].sort();
}

function selectedWorkloadCoins() {
  const preferences = state.workloadPreferences;
  const available = supportedWorkloadCoins();
  const selected = preferences.coins === null ? available : preferences.coins.filter((coin) => available.includes(coin));
  return preferences.mode === "single" ? selected.slice(0, 1) : [...new Set(selected)];
}

function chooseWorkloadCoin(coin) {
  if (!supportedWorkloadCoins().includes(coin)) return;
  const preferences = state.workloadPreferences;
  if (preferences.mode === "single") preferences.coins = [coin];
  else {
    const selected = new Set(selectedWorkloadCoins());
    if (selected.has(coin)) selected.delete(coin); else selected.add(coin);
    preferences.coins = [...selected];
  }
  persistWorkloadPreferences();
  renderWorkloadCoinControls();
  renderWorkloadSummary();
}

function setWorkloadCoinMode(mode) {
  if (!["single", "multiple"].includes(mode)) return;
  const selected = selectedWorkloadCoins();
  state.workloadPreferences.mode = mode;
  state.workloadPreferences.coins = mode === "single" ? selected.slice(0, 1) : selected;
  persistWorkloadPreferences();
  renderWorkloadCoinControls();
  renderWorkloadSummary();
}

function renderWorkloadCoinControls() {
  const root = $("#workloadCoinOptions");
  if (!root) return;
  const coins = supportedWorkloadCoins();
  const selected = new Set(selectedWorkloadCoins());
  const signature = JSON.stringify(coins);
  if (root.dataset.coins !== signature) {
    root.dataset.coins = signature;
    root.innerHTML = coins.map((coin, index) => `<button type="button" class="btn btn-secondary btn-small" data-workload-coin="${escapeHtml(coin)}" style="--coin-color:${WORKLOAD_COLORS[index % WORKLOAD_COLORS.length]}">${escapeHtml(coin)}</button>`).join("") || '<small>所选时间范围暂无已上报币种</small>';
    $$('[data-workload-coin]', root).forEach((button) => button.addEventListener("click", () => chooseWorkloadCoin(button.dataset.workloadCoin)));
  }
  $$('[data-workload-coin]', root).forEach((button) => {
    const active = selected.has(button.dataset.workloadCoin);
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  $$('[data-workload-coin-mode]').forEach((button) => {
    const active = button.dataset.workloadCoinMode === state.workloadPreferences.mode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  const weights = $("#workloadCoinWeights");
  let focusedCoin = "";
  if (weights && weights.dataset.coins !== signature) {
    focusedCoin = document.activeElement?.dataset?.workloadWeight || "";
    weights.dataset.coins = signature;
    weights.innerHTML = coins.map((coin) => `<label data-workload-weight-row="${escapeHtml(coin)}">${escapeHtml(coin)} 权重<input type="number" min="0" step="any" inputmode="decimal" data-workload-weight="${escapeHtml(coin)}" aria-label="${escapeHtml(coin)} 每 GH 的折算单位权重" placeholder="待设置"><small>折算单位 / GH</small></label>`).join("");
    $$('[data-workload-weight]', weights).forEach((input) => input.addEventListener("input", () => {
      state.workloadPreferences.weights[input.dataset.workloadWeight] = input.validity?.badInput ? "" : input.value;
      persistWorkloadPreferences();
      renderWorkloadSummary();
    }));
  }
  $$('[data-workload-weight]', weights || root).forEach((input) => {
    input.disabled = !selected.has(input.dataset.workloadWeight);
    if (document.activeElement !== input) input.value = state.workloadPreferences.weights[input.dataset.workloadWeight] ?? "";
  });
  if (focusedCoin) $$('[data-workload-weight]', weights).find((input) => input.dataset.workloadWeight === focusedCoin)?.focus();
  const legacy = $("#workloadAlgorithm");
  if (legacy) {
    legacy.innerHTML = '<option value=""></option>' + coins.map((coin) => `<option value="${escapeHtml(coin)}">${escapeHtml(coin)}</option>`).join("");
    legacy.value = selected.size === 1 ? [...selected][0] : "";
  }
}

function workloadValueNumber(value) {
  const numeric = Number(value?.value_number ?? value?.value ?? 0);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : 0;
}

function formatWorkAmount(value, unit = "H") {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return "—";
  const suffixes = ["H", "kH", "MH", "GH", "TH", "PH", "EH", "ZH", "YH"];
  if (String(unit || "H").toUpperCase() !== "H") return `${numeric.toLocaleString("zh-CN", { maximumFractionDigits: 2 })} ${unit}`;
  let scaled = numeric;
  let suffixIndex = 0;
  while (scaled >= 1000 && suffixIndex < suffixes.length - 1) {
    scaled /= 1000;
    suffixIndex += 1;
  }
  const maximumFractionDigits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
  return `${scaled.toLocaleString("zh-CN", { maximumFractionDigits })} ${suffixes[suffixIndex]}`;
}

function formatWorkloadPercentage(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return "0%";
  const maximumFractionDigits = numeric >= 10 ? 1 : 2;
  return `${numeric.toLocaleString("zh-CN", { maximumFractionDigits })}%`;
}

function workloadOwnerAgentId(value) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value) ? value : "";
}

function workloadOwnerRecord(value) {
  const record = { revision: "", groups: [] };
  if (!value || typeof value !== "object" || Array.isArray(value)) return record;
  if (typeof value.revision === "string" && value.revision.length <= 128) record.revision = value.revision;
  const ids = new Set(), assigned = new Set();
  for (const source of Array.isArray(value.groups) ? value.groups : []) {
    const id = workloadOwnerAgentId(source?.id);
    const name = typeof source?.name === "string" ? source.name.trim() : "";
    if (!id || ids.has(id) || !name || name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) continue;
    ids.add(id);
    const agents = [...new Set((Array.isArray(source.agent_ids) ? source.agent_ids : []).map(workloadOwnerAgentId).filter(Boolean))]
      .filter((agent) => { if (assigned.has(agent)) return false; assigned.add(agent); return true; });
    if (agents.length) record.groups.push({ id, name, agent_ids: agents });
  }
  return record;
}

function workloadOwnersKey() {
  return `rigpilot_workload_owners_v1:${state.user?.username || ""}`;
}

function readWorkloadOwners() {
  try {
    const raw = localStorage.getItem(workloadOwnersKey());
    if (raw === null || raw.length > 1024 * 1024) return null;
    const value = JSON.parse(raw);
    if (!value || typeof value.revision !== "string" || !Array.isArray(value.groups)) return null;
    const record = workloadOwnerRecord(value);
    // Invalid legacy records must not be imported as an empty server setting.
    if (record.groups.length !== value.groups.length || value.groups.some((group, index) => (
      group.id !== record.groups[index].id || group.name !== record.groups[index].name
        || JSON.stringify(group.agent_ids) !== JSON.stringify(record.groups[index].agent_ids)
    ))) return null;
    return record.groups;
  } catch { return null; }
}

function workloadServerOwnerRecord(value) {
  if (!value || typeof value.initialized !== "boolean" || !Number.isSafeInteger(value.revision)
      || value.revision < 0 || !Array.isArray(value.groups)
      || (value.initialized ? value.revision < 1 : value.revision !== 0 || value.groups.length !== 0)) {
    throw new Error("服务器归属记录格式异常");
  }
  const groups = workloadOwnerRecord(value).groups;
  if (groups.length !== value.groups.length || value.groups.some((group, index) => (
    group.id !== groups[index].id || group.name !== groups[index].name
      || JSON.stringify(group.agent_ids) !== JSON.stringify(groups[index].agent_ids)
  ))) throw new Error("服务器归属记录格式异常");
  return { initialized: value.initialized, revision: value.revision, groups, updated_at: value.updated_at || null };
}

function workloadOwnersContext() {
  return { authEpoch: state.authEpoch, token: state.token, username: state.user?.username,
    requestId: ++state.workloadOwnersRequestId };
}

function workloadOwnersContextCurrent(context) {
  return Boolean(context.username && context.token && context.authEpoch === state.authEpoch
    && context.token === state.token && context.username === state.user?.username
    && context.requestId === state.workloadOwnersRequestId);
}

async function loadWorkloadOwners({ discardDraft = false, migrate = true } = {}) {
  const username = state.user?.username;
  if (!username || !state.token || state.workloadOwnersBusy) return false;
  if (state.workloadOwnersUser !== username) {
    state.workloadOwners = { initialized: false, revision: 0, groups: [] };
    state.workloadOwnersLoaded = false;
    state.workloadOwnersUser = username;
    state.workloadOwnerDraft = null;
    state.workloadOwnerError = "";
    state.workloadOwnersLegacy = readWorkloadOwners();
  }
  const context = workloadOwnersContext();
  state.workloadOwnersBusy = "loading";
  renderWorkloadOwnerControls();
  try {
    let record = workloadServerOwnerRecord(await api("/api/workload-owner-groups"));
    if (!workloadOwnersContextCurrent(context)) return false;
    // An existing empty row is initialized too. Only an actual missing row
    // can migrate browser data, and CAS 0 protects concurrent first imports.
    if (migrate && !record.initialized && state.workloadOwnersLegacy !== null && !state.workloadOwnerDraft) {
      state.workloadOwnersBusy = "saving";
      renderWorkloadOwnerControls();
      try {
        record = workloadServerOwnerRecord(await api("/api/workload-owner-groups", {
          method: "PUT", body: { expected_revision: 0, groups: state.workloadOwnersLegacy },
        }));
      } catch (error) {
        if (!workloadOwnersContextCurrent(context)) return false;
        if (error.status !== 409) throw error;
        record = workloadServerOwnerRecord(await api("/api/workload-owner-groups"));
      }
      if (!workloadOwnersContextCurrent(context)) return false;
    }
    state.workloadOwners = record;
    state.workloadOwnersLoaded = true;
    if (JSON.stringify(record.groups) === JSON.stringify(state.workloadOwnersLegacy)) state.workloadOwnersLegacy = null;
    if (discardDraft) state.workloadOwnerDraft = null;
    // A refresh does not erase an outstanding save error or editing draft.
    if (!state.workloadOwnerDraft) state.workloadOwnerError = "";
    return true;
  } catch (error) {
    if (!workloadOwnersContextCurrent(context)) return false;
    state.workloadOwnerError = `归属未保存或载入失败：${error.message || "请重试"}。当前草稿已保留。`;
    return false;
  } finally {
    if (workloadOwnersContextCurrent(context)) {
      state.workloadOwnersBusy = "";
      renderWorkloadOwnerControls();
      renderWorkloadSummary();
    }
  }
}

async function commitWorkloadOwners(groups, expectedRevision) {
  if (!state.workloadOwnersLoaded || state.workloadOwnersBusy || !state.user?.username) return false;
  if (expectedRevision !== state.workloadOwners.revision) {
    state.workloadOwnerError = "未保存：服务器归属已更新，当前草稿已保留。请载入服务器归属后再编辑。";
    return false;
  }
  const context = workloadOwnersContext();
  state.workloadOwnersBusy = "saving";
  renderWorkloadOwnerControls();
  try {
    const record = workloadServerOwnerRecord(await api("/api/workload-owner-groups", {
      method: "PUT", body: { expected_revision: expectedRevision, groups },
    }));
    if (!workloadOwnersContextCurrent(context)) return false;
    state.workloadOwners = record;
    state.workloadOwnerError = "";
    return true;
  } catch (error) {
    if (!workloadOwnersContextCurrent(context)) return false;
    state.workloadOwnerError = error.status === 409
      ? "未保存：归属已被其他页面修改，当前草稿已保留。请载入服务器归属后再编辑。"
      : `未保存：${error.message || "服务器保存失败"}。当前草稿已保留。`;
    return false;
  } finally {
    if (workloadOwnersContextCurrent(context)) {
      state.workloadOwnersBusy = "";
      renderWorkloadOwnerControls();
      renderWorkloadSummary();
    }
  }
}

async function importLegacyWorkloadOwners() {
  if (state.workloadOwnersLegacy === null || state.workloadOwnerDraft) return false;
  const legacy = state.workloadOwnersLegacy;
  if (!await commitWorkloadOwners(legacy, state.workloadOwners.revision)) return false;
  if (state.workloadOwnersLegacy === legacy) state.workloadOwnersLegacy = null;
  renderWorkloadOwnerControls();
  return true;
}

function workloadOwnerAgentCatalog() {
  const agents = new Map();
  for (const agent of state.agents) {
    const id = workloadOwnerAgentId(agent?.id);
    if (id) agents.set(id, { id, name: agent.name || agent.hostname || id, hostname: agent.hostname || "", status: agent.status || "" });
  }
  for (const series of state.workload?.series || []) {
    for (const device of workloadIndividualDevices(series)) {
      const id = workloadOwnerAgentId(device?.agent_id);
      if (id && !agents.has(id)) agents.set(id, { id, name: device.agent_name || device.hostname || id, hostname: device.hostname || "", status: "" });
    }
  }
  const known = new Set([...(state.workloadOwners?.groups || []).flatMap((group) => group.agent_ids), ...(state.workloadOwnerDraft?.agent_ids || [])]);
  for (const id of known) if (!agents.has(id)) agents.set(id, { id, name: id, hostname: "", status: "未在当前设备列表" });
  return [...agents.values()].sort((a, b) => a.name.localeCompare(b.name, "zh-CN") || a.id.localeCompare(b.id));
}

function beginWorkloadOwnerEdit(id = "") {
  if (!state.workloadOwnersLoaded || state.workloadOwnersBusy) return;
  const group = state.workloadOwners.groups.find((item) => item.id === id);
  if (id && !group) return;
  state.workloadOwnerDraft = { id, name: group?.name || "", agent_ids: [...(group?.agent_ids || [])], baseRevision: state.workloadOwners.revision };
  state.workloadOwnerError = "";
  renderWorkloadOwnerControls();
  $("#workloadOwnerName")?.focus();
}

function cancelWorkloadOwnerEdit() {
  if (state.workloadOwnersBusy) return;
  state.workloadOwnerDraft = null;
  state.workloadOwnerError = "";
  renderWorkloadOwnerControls();
  renderWorkloadSummary();
}

async function reloadSavedWorkloadOwners() {
  return loadWorkloadOwners({ discardDraft: true, migrate: false });
}

async function saveWorkloadOwner() {
  const draft = state.workloadOwnerDraft;
  if (!draft || !state.workloadOwnersLoaded || state.workloadOwnersBusy) return;
  const name = draft.name.trim();
  const agents = [...new Set(draft.agent_ids.map(workloadOwnerAgentId).filter(Boolean))];
  if (!name || name.length > 80 || /[\x00-\x1f\x7f]/.test(name) || !agents.length) {
    state.workloadOwnerError = "请填写有效人名并至少选择一台矿工。";
    renderWorkloadOwnerControls();
    return;
  }
  if (state.workloadOwners.groups.some((group) => group.id !== draft.id && group.name === name)) {
    state.workloadOwnerError = "已有相同人名，请编辑该分组或使用能区分的人名。";
    renderWorkloadOwnerControls();
    return;
  }
  const id = draft.id || globalThis.crypto?.randomUUID?.() || `owner-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const selected = new Set(agents);
  const groups = state.workloadOwners.groups.filter((group) => group.id !== draft.id)
    .map((group) => ({ ...group, agent_ids: group.agent_ids.filter((agent) => !selected.has(agent)) }))
    .filter((group) => group.agent_ids.length);
  groups.push({ id, name, agent_ids: agents });
  if (await commitWorkloadOwners(groups, draft.baseRevision) && state.workloadOwnerDraft === draft) {
    state.workloadOwnerDraft = null;
    state.workloadOwnerError = "";
  }
  renderWorkloadOwnerControls();
  renderWorkloadSummary();
}

async function removeWorkloadOwner(id) {
  if (!state.workloadOwnersLoaded || state.workloadOwnersBusy || state.workloadOwnerDraft) return;
  const expectedRevision = state.workloadOwners.revision;
  if (!state.workloadOwners.groups.some((group) => group.id === id)) return;
  const groups = state.workloadOwners.groups.filter((group) => group.id !== id);
  if (await commitWorkloadOwners(groups, expectedRevision)) {
    if (state.workloadOwnerDraft?.id === id) state.workloadOwnerDraft = null;
    state.workloadOwnerError = "";
  }
  renderWorkloadOwnerControls();
  renderWorkloadSummary();
}

function renderWorkloadOwnerControls() {
  state.renderPearlEstimate?.();
  const list = $("#workloadOwnerGroups");
  if (!list) return;
  const groups = state.workloadOwners.groups;
  const blocked = !state.workloadOwnersLoaded || Boolean(state.workloadOwnersBusy);
  const signature = JSON.stringify(groups);
  if (list.dataset.groups !== signature) {
    list.dataset.groups = signature;
    list.innerHTML = groups.map((group) => `<div class="workload-owner-group"><div><strong>${escapeHtml(group.name)}</strong><small>${group.agent_ids.length} 台矿工</small></div><button type="button" class="btn btn-secondary btn-small" data-edit-workload-owner="${escapeHtml(group.id)}">编辑</button><button type="button" class="btn btn-secondary btn-small" data-remove-workload-owner="${escapeHtml(group.id)}">解除分组</button></div>`).join("") || '<small>未分组矿工按各自 Agent ID 独立显示。</small>';
    $$('[data-edit-workload-owner]', list).forEach((button) => button.addEventListener("click", () => beginWorkloadOwnerEdit(button.dataset.editWorkloadOwner)));
    $$('[data-remove-workload-owner]', list).forEach((button) => button.addEventListener("click", () => removeWorkloadOwner(button.dataset.removeWorkloadOwner)));
  }
  const draft = state.workloadOwnerDraft;
  const add = $("#workloadOwnerAdd"), reload = $("#workloadOwnerReload"), legacy = $("#workloadOwnerImport");
  if (add) add.disabled = blocked;
  if (reload) reload.disabled = Boolean(state.workloadOwnersBusy);
  if (legacy) { legacy.hidden = state.workloadOwnersLegacy === null; legacy.disabled = blocked || Boolean(draft); }
  $$('[data-edit-workload-owner], [data-remove-workload-owner]', list).forEach((button) => { button.disabled = blocked || Boolean(draft); });
  const form = $("#workloadOwnerForm");
  if (form) {
    form.hidden = !draft;
    $$('button', form).forEach((button) => { button.disabled = blocked; });
    // Background reads leave focused draft inputs usable and intact.
    $$('input', form).forEach((input) => { input.disabled = !state.workloadOwnersLoaded || state.workloadOwnersBusy === "saving"; });
  }
  const name = $("#workloadOwnerName");
  if (name && draft && document.activeElement !== name) name.value = draft.name;
  const picker = $("#workloadOwnerAgents");
  if (picker && draft) {
    const catalog = workloadOwnerAgentCatalog();
    const choices = JSON.stringify([catalog, signature]);
    const assignments = workloadOwnerAssignments();
    if (picker.dataset.choices !== choices) {
      const focusedId = document.activeElement?.dataset?.workloadOwnerAgent;
      picker.dataset.choices = choices;
      picker.innerHTML = catalog.map((agent) => `<label><input type="checkbox" data-workload-owner-agent="${escapeHtml(agent.id)}"><span><strong>${escapeHtml(agent.name)}</strong><small>${escapeHtml([agent.hostname, agent.id, agent.status === "offline" ? "离线" : agent.status, assignments.get(agent.id)?.name ? `当前归属：${assignments.get(agent.id).name}` : "未分组"].filter(Boolean).join(" · "))}</small></span></label>`).join("");
      $$('[data-workload-owner-agent]', picker).forEach((input) => {
        input.checked = draft.agent_ids.includes(input.dataset.workloadOwnerAgent);
        input.disabled = !state.workloadOwnersLoaded || state.workloadOwnersBusy === "saving";
        input.addEventListener("change", () => {
          const current = state.workloadOwnerDraft;
          if (!current || state.workloadOwnersBusy === "saving") return;
          const selected = new Set(current.agent_ids);
          if (input.checked) selected.add(input.dataset.workloadOwnerAgent); else selected.delete(input.dataset.workloadOwnerAgent);
          current.agent_ids = [...selected];
        });
      });
      if (focusedId) $$('[data-workload-owner-agent]', picker).find((input) => input.dataset.workloadOwnerAgent === focusedId)?.focus();
    } else $$('[data-workload-owner-agent]', picker).forEach((input) => {
      input.checked = draft.agent_ids.includes(input.dataset.workloadOwnerAgent);
      input.disabled = !state.workloadOwnersLoaded || state.workloadOwnersBusy === "saving";
    });
  }
  const error = $("#workloadOwnerError");
  if (error) error.textContent = state.workloadOwnerError;
  const notice = $("#workloadOwnerNotice");
  if (notice) notice.textContent = state.workloadOwnerError;
  const status = $("#workloadOwnersStatus");
  if (status) status.textContent = state.workloadOwnersBusy === "saving" ? "正在保存到服务器…"
    : state.workloadOwnersBusy ? "正在载入服务器归属…"
      : !state.workloadOwnersLoaded ? "尚未载入服务器归属，请重试。"
        : draft ? "草稿未保存；归属按登录账号保存在服务器。"
          : "归属按登录账号保存在服务器，可在不同浏览器使用；原始历史不改。";
}

function workloadIndividualDevices(series) {
  if (Array.isArray(series?.individual_devices)) return series.individual_devices;
  // An old name-merged amount cannot be assigned to its representative ID.
  return (Array.isArray(series?.devices) ? series.devices : []).filter((device) => (
    device?.agent_id && !(Number(device.device_count) > 1)
      && (!Array.isArray(device.agent_ids) || device.agent_ids.length <= 1)
  ));
}

function workloadOwnerAssignments() {
  const assignments = new Map();
  for (const group of state.workloadOwners?.groups || []) {
    for (const id of group.agent_ids) assignments.set(id, group);
  }
  return assignments;
}

function workloadCombinedModel() {
  const data = state.workload || {};
  const selected = selectedWorkloadCoins();
  const selectedSet = new Set(selected);
  const weights = state.workloadPreferences.weights;
  const missing = selected.filter((coin) => workloadWeightNumber(weights[coin]) === null);
  const series = new Map();
  (Array.isArray(data.series) ? data.series : []).forEach((item) => {
    const coin = workloadCanonicalCoin(item?.coin);
    if (coin && selectedSet.has(coin) && !series.has(coin) && Array.isArray(item.devices)) series.set(coin, item);
  });
  let total = 0;
  let overflow = false;
  let detailUnavailable = false;
  const devices = new Map();
  for (const coin of selected) {
    const item = series.get(coin);
    const suppliedTotal = data.fleet_totals_by_coin?.[coin] ?? data.fleet_totals?.[coin] ?? item?.series_total ?? item?.total_number ?? item?.total ?? 0;
    const rawTotal = Number(suppliedTotal);
    const weight = workloadWeightNumber(weights[coin]);
    const folded = weight === null ? null : rawTotal / WORKLOAD_FOLD_HASHES * weight;
    if (!Number.isFinite(rawTotal) || rawTotal < 0 || (folded !== null && !Number.isFinite(folded))) overflow = true;
    else if (folded !== null) total += folded;
    if (item && !Array.isArray(item.individual_devices)
        && item.devices.some((device) => Number(device?.device_count) > 1 || device?.agent_ids?.length > 1)) detailUnavailable = true;
    const seen = new Set();
    for (const device of workloadIndividualDevices(item)) {
      const id = workloadOwnerAgentId(device?.agent_id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      let row = devices.get(id);
      if (!row) {
        row = { id, name: device.agent_name || device.hostname || id, hostname: device.hostname || "", agent_ids: new Set([id]), raw: {}, value: 0, has_coverage_gap: false };
        devices.set(id, row);
      }
      const amount = workloadValueNumber(device);
      row.raw[coin] = amount;
      row.has_coverage_gap ||= device.has_coverage_gap === true;
      if (weight !== null) row.value += amount / WORKLOAD_FOLD_HASHES * weight;
      if (!Number.isFinite(row.value)) overflow = true;
    }
  }
  const assignments = workloadOwnerAssignments();
  const groups = new Map();
  for (const device of devices.values()) {
    const owner = assignments.get(device.id);
    const key = owner ? `owner:${owner.id}` : `agent:${device.id}`;
    let group = groups.get(key);
    if (!group) {
      group = { id: key, name: owner?.name || device.name, owner_id: owner?.id || "", agent_ids: new Set(), members: [], raw: {}, value: 0, has_coverage_gap: false };
      groups.set(key, group);
    }
    group.members.push(device);
    group.agent_ids.add(device.id);
    group.value += device.value;
    for (const [coin, amount] of Object.entries(device.raw)) group.raw[coin] = (group.raw[coin] || 0) + amount;
    group.has_coverage_gap ||= device.has_coverage_gap;
    if (!Number.isFinite(group.value)) overflow = true;
  }
  if (!Number.isFinite(total)) overflow = true;
  const ready = selected.length > 0 && missing.length === 0 && !overflow && !detailUnavailable;
  const rows = [...groups.values()].sort((left, right) => (ready ? right.value - left.value : 0) || left.name.localeCompare(right.name, "zh-CN") || left.id.localeCompare(right.id));
  return { coins: selected, missing, ready, overflow, detailUnavailable, total: ready ? total : null, rows };
}

function formatWorkloadWeightedAmount(value) {
  if (!Number.isFinite(value) || value < 0) return "—";
  return `${value > 0 && value < 1e-6 ? value.toExponential(3) : value.toLocaleString("zh-CN", { maximumSignificantDigits: 6 })} WU`;
}

function syncWorkloadRevenueInput(model) {
  const input = $("#workloadRevenueTotal");
  if (!input) return;
  input.disabled = !model?.ready || !(model.total > 0);
  if (document.activeElement !== input) input.value = state.workloadRevenueAmount;
  const hint = $("#workloadRevenueHint");
  if (hint) hint.textContent = input.disabled ? "设置所选币种权重且折算总量大于 0 后，可按占比分配" : "按当前选中币种的加权全矿场占比分配";
  const status = $("#workloadWeightsStatus");
  if (status) status.textContent = state.workloadPreferencesStorageError
    ? "浏览器未允许保存，当前会话仍保留设置" : "币种选择与有效权重已按账号保存在当前浏览器";
}

function rememberWorkloadRevenueTotal() {
  state.workloadRevenueAmount = $("#workloadRevenueTotal")?.value ?? "";
  renderWorkloadSummary();
}

function workloadRevenueTotal() {
  const input = $("#workloadRevenueTotal");
  if (input?.disabled || input?.validity?.badInput) return null;
  const raw = String(input?.value ?? "").trim();
  if (!raw) return null;
  const numeric = Number(raw);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
}

function workloadRevenueForPercentage(total, percentage) {
  if (total === null || total === undefined) return null;
  const numericTotal = Number(total);
  const numericPercentage = Number(percentage);
  if (!Number.isFinite(numericTotal) || numericTotal < 0 || !Number.isFinite(numericPercentage)) return null;
  return numericTotal * (Math.max(0, Math.min(100, numericPercentage)) / 100);
}

function formatWorkloadRevenue(value) {
  if (value === null || value === undefined) return "—";
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return "—";
  const maximumFractionDigits = numeric > 0 && numeric < 0.01 ? 8 : 2;
  return numeric.toLocaleString("zh-CN", {
    minimumFractionDigits: Math.min(2, maximumFractionDigits),
    maximumFractionDigits,
  });
}

function renderWorkloadSummary() {
  const container = $("#workloadSummary");
  if (!container) return;
  if (state.workloadLoading || state.workloadError || !state.workloadHasRequested) {
    syncWorkloadRevenueInput(null);
    container.innerHTML = state.workloadError
      ? `<div class="workload-state is-error"><strong>工作量读取失败</strong><span>${escapeHtml(state.workloadError)}</span></div>`
      : `<div class="workload-state">${state.workloadLoading ? "正在读取工作量…" : "进入工作量页面后读取统计"}</div>`;
    return;
  }
  rememberDisclosures(container);
  const model = workloadCombinedModel();
  syncWorkloadRevenueInput(model);
  if (!model.coins.length || !model.rows.length) {
    container.innerHTML = `<div class="workload-state"><strong>${model.detailUnavailable ? "缺少逐矿工明细，请重新查询" : model.coins.length ? "所选范围暂无工作量" : "请选择一个或多个币种"}</strong><span>仅统计真实已上报的原始积分，不补算未观测时段。</span></div>`;
    return;
  }
  const reason = model.detailUnavailable ? "缺少逐矿工明细，请重新查询后再分组汇总。" : model.overflow ? "权重导致折算值超出范围，请调整" : model.missing.length ? `待设置或修正权重：${model.missing.join("、")}` : model.total === 0 ? "折算总量为 0，暂无可分配收益" : "";
  const revenueTotal = workloadRevenueTotal();
  const rows = model.rows.map((row) => {
    const percentage = model.ready && model.total > 0 ? row.value / model.total * 100 : null;
    const rawDescription = model.coins.filter((coin) => coin in row.raw).map((coin) => `${coin} 原始 ${formatWorkAmount(row.raw[coin], "H")} · 权重 ${state.workloadPreferences.weights[coin] || "未设置"} WU/GH`).join("\n");
    const composition = model.ready && model.total > 0 ? model.coins.map((coin, index) => {
      const contribution = (row.raw[coin] || 0) / WORKLOAD_FOLD_HASHES * workloadWeightNumber(state.workloadPreferences.weights[coin]);
      return `<i style="width:${(contribution / model.total * 100).toFixed(6)}%;background:${WORKLOAD_COLORS[index % WORKLOAD_COLORS.length]}" title="${escapeHtml(`${coin}：${formatWorkAmount(row.raw[coin] || 0, "H")} → ${formatWorkloadWeightedAmount(contribution)}`)}"></i>`;
    }).join("") : "";
    const revenue = percentage === null ? null : workloadRevenueForPercentage(revenueTotal, percentage);
    return `<div class="workload-device-row" title="${escapeHtml(rawDescription)}"><div class="workload-device-name"><strong>${escapeHtml(row.name)}</strong>${row.owner_id ? `<small>归属分组 · ${row.agent_ids.size} 台矿工</small>` : `<small>未分组 · ${escapeHtml(row.members[0]?.hostname || row.members[0]?.id || "")}</small>`}${row.has_coverage_gap ? '<small>含观测中断恢复积分</small>' : ""}</div><div class="workload-measure"><div class="workload-bar workload-stacked-bar">${composition}</div><span class="workload-percentage">${percentage === null ? "—" : escapeHtml(formatWorkloadPercentage(percentage))}</span><b class="workload-value">${model.ready ? escapeHtml(formatWorkloadWeightedAmount(row.value)) : "待折算"}</b><span class="workload-revenue" title="总金额 × 所选币种加权全矿场占比"><small>收益</small><strong>${escapeHtml(formatWorkloadRevenue(revenue))}</strong></span></div><div class="workload-raw-breakdown">${model.coins.filter((coin) => coin in row.raw).map((coin) => `<span>${escapeHtml(coin)} ${escapeHtml(formatWorkAmount(row.raw[coin], "H"))}</span>`).join("")}</div>${row.owner_id ? `<details class="workload-owner-members" data-disclosure-key="${escapeHtml(disclosureKey("workload-owner", row.owner_id))}"><summary>成员明细（${row.members.length} 台）</summary>${row.members.map((member) => `<div><strong>${escapeHtml(member.name)}</strong><small>${escapeHtml([member.hostname, member.id].filter(Boolean).join(" · "))}</small><span>${model.ready ? escapeHtml(formatWorkloadWeightedAmount(member.value)) : "待折算"} · ${escapeHtml(Object.entries(member.raw).map(([coin, value]) => `${coin} ${formatWorkAmount(value, "H")}`).join(" / "))}</span></div>`).join("")}</details>` : ""}</div>`;
  }).join("");
  const legend = model.coins.map((coin, index) => `<span><i style="background:${WORKLOAD_COLORS[index % WORKLOAD_COLORS.length]}"></i>${escapeHtml(coin)} · ${escapeHtml(String(state.workloadPreferences.weights[coin] ?? "未设置"))} WU/GH</span>`).join("");
  container.innerHTML = `<section class="workload-algorithm-card workload-combined-card"><header><div><strong>合并工作量</strong><span class="workload-basis is-estimated">用户权重折算 · 原始 H 为算力积分</span></div><span>所选全矿场合计 <b>${model.ready ? escapeHtml(formatWorkloadWeightedAmount(model.total)) : model.overflow ? "超出范围" : "待设置权重"}</b></span></header>${reason ? `<p class="workload-fold-notice">${escapeHtml(reason)}</p>` : ""}<div class="workload-coin-legend">${legend}</div><div class="workload-device-list">${rows}</div></section>`;
  restoreDisclosures(container);
}

async function refreshWorkloadSummary() {
  const error = $("#workloadError");
  if (error) error.textContent = "";
  // A newly saved interval supersedes any pending response, including when
  // the new interval must wait for another minute or exceeds retention.
  const requestId = ++state.workloadRequestId;
  state.workloadAppliedSettlement = state.settlementNote?.settlement_at || null;
  state.workloadHasRequested = true;
  state.workloadLastRequestAt = Date.now();
  let request;
  try {
    request = workloadRangeForRequest();
  } catch (rangeError) {
    state.workloadLoading = false;
    state.workloadError = rangeError.message;
    if (error) error.textContent = rangeError.message;
    renderWorkloadSummary();
    return false;
  }
  state.workloadLoading = true;
  state.workloadError = "";
  const authEpoch = state.authEpoch;
  renderWorkloadSummary();
  try {
    const workloadDocument = await api(request.path);
    if (requestId !== state.workloadRequestId || authEpoch !== state.authEpoch) return false;
    state.workload = workloadDocument;
    state.workloadLoading = false;
    renderWorkloadFilterOptions();
    renderWorkloadSummary();
    loadWorkloadOwners({ migrate: false });
    return true;
  } catch (requestError) {
    if (requestId !== state.workloadRequestId || authEpoch !== state.authEpoch) return false;
    state.workloadLoading = false;
    state.workloadError = requestError.message || "工作量读取失败";
    if (error) error.textContent = state.workloadError;
    renderWorkloadSummary();
    return false;
  }
}

function workloadRefreshDue() {
  const savedChanged = state.workloadFollowSettlement && state.settlementNoteLoaded
    && (state.settlementNote?.settlement_at || null) !== state.workloadAppliedSettlement;
  const due = !state.workloadLoading
    && (!state.workloadHasRequested || Date.now() - state.workloadLastRequestAt >= 60000);
  return state.page === "workload" && Boolean(state.token) && (savedChanged || due);
}

function settlementLocalValue(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function settlementIsoFromLocal(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(value || ""));
  if (!match || Number(match[5]) % 5 !== 0) throw new Error("结算时间必须选择 5 分钟整点");
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("请选择有效的结算时间");
  return date.toISOString();
}

function renderWorkloadSettlementNote() {
  const input = $("#workloadSettlementNote");
  const button = $("#workloadSettlementNoteSave");
  const syncButton = $("#workloadSettlementUseAsStart");
  const status = $("#workloadSettlementNoteStatus");
  const legacy = $("#workloadSettlementLegacyNote");
  if (!input || !button || !syncButton || !status || !legacy) return;

  const canSave = state.user?.role === "admin" || state.user?.role === "operator";
  const record = state.settlementNote && typeof state.settlementNote === "object"
    ? state.settlementNote
    : { settlement_at: null, legacy_note: null, updated_at: null, updated_by: null, revision: 0 };
  if (!state.settlementNoteDirty && document.activeElement !== input) input.value = settlementLocalValue(record.settlement_at);
  const ready = state.settlementNoteLoaded;
  input.readOnly = !canSave || !ready || state.settlementNoteSaving;
  button.disabled = !canSave || !ready || state.settlementNoteSaving || !input.value;
  syncButton.disabled = !ready || !record.settlement_at;
  button.textContent = state.settlementNoteSaving ? "保存中…" : "保存结算时间";
  legacy.textContent = record.legacy_note ? `旧版结算备注（只读）：${record.legacy_note}` : "";
  legacy.classList.toggle("hidden", !record.legacy_note);
  status.classList.remove("is-error", "is-success", "is-dirty");

  if (state.settlementNoteSaving) {
    status.textContent = "正在保存到控制端…";
  } else if (state.settlementNoteError) {
    status.textContent = state.settlementNoteError;
    status.classList.add("is-error");
  } else if (!state.settlementNoteLoaded) {
    status.textContent = "正在读取结算时间…";
  } else if (state.settlementNoteNotice) {
    status.textContent = state.settlementNoteNotice;
    status.classList.add("is-dirty");
  } else if (state.settlementNoteDirty) {
    status.textContent = "时间有修改，尚未保存";
    status.classList.add("is-dirty");
  } else if (record.settlement_at) {
    const updatedAt = record.updated_at ? formatTime(record.updated_at, false) : "";
    const updatedBy = String(record.updated_by || "").trim();
    const savedBy = [updatedBy ? `${updatedBy} 保存` : "", updatedAt].filter(Boolean).join(" · ");
    status.textContent = `已保存结算时间${savedBy ? ` · ${savedBy}` : ""}${canSave ? " · 再次保存可刷新记录时间" : " · 只读"}`;
    status.classList.add("is-success");
  } else {
    status.textContent = canSave ? "尚未保存结算时间" : "尚无结算时间 · 只读";
  }
}

function useSavedSettlementAsWorkloadStart() {
  if (!state.settlementNote?.settlement_at || !state.settlementNoteLoaded) return false;
  state.workloadFollowSettlement = true;
  state.workloadHasRequested = false;
  if (state.page === "workload") void refreshWorkloadSummary();
  return true;
}

async function saveWorkloadSettlementNote() {
  const input = $("#workloadSettlementNote");
  if (!input || !state.settlementNoteLoaded || state.settlementNoteSaving) return false;
  if (state.user?.role !== "admin" && state.user?.role !== "operator") return false;
  let settlementAt;
  try {
    settlementAt = settlementIsoFromLocal(input.value);
  } catch (validationError) {
    state.settlementNoteError = validationError.message;
    renderWorkloadSettlementNote();
    return false;
  }

  const authEpoch = state.authEpoch, tokenAtStart = state.token;
  const isCurrent = () => authEpoch === state.authEpoch && tokenAtStart === state.token;
  const draft = input.value;
  state.settlementNoteSaving = true;
  state.settlementNoteError = "";
  renderWorkloadSettlementNote();
  try {
    const record = await api(WORKLOAD_SETTLEMENT_NOTE_PATH, {
      method: "PUT",
      body: {
        settlement_at: settlementAt,
        expected_revision: Number(state.settlementNote?.revision) || 0,
      },
    });
    if (!isCurrent()) return false;
    state.settlementNote = record;
    state.settlementNoteLoaded = true;
    state.settlementNoteDirty = false;
    state.settlementNoteNotice = "";
    input.value = settlementLocalValue(record?.settlement_at);
    toast("结算时间已保存");
    useSavedSettlementAsWorkloadStart();
    return true;
  } catch (requestError) {
    if (!isCurrent()) return false;
    if (requestError?.status === 409) {
      try {
        const latest = await api(WORKLOAD_SETTLEMENT_NOTE_PATH);
        if (!isCurrent()) return false;
        state.settlementNote = latest;
        state.settlementNoteLoaded = true;
        state.settlementNoteDirty = true;
        state.settlementNoteError = "";
        state.settlementNoteNotice = "服务器结算时间刚被其他用户更新；当前选择已保留，请核对后再次保存";
        input.value = draft;
      } catch (reloadError) {
        if (!isCurrent()) return false;
        state.settlementNoteLoaded = false;
        state.settlementNoteError = reloadError.message || "结算时间版本冲突，读取服务器最新版失败";
      }
    } else {
      state.settlementNoteError = requestError.message || "结算时间保存失败";
    }
    return false;
  } finally {
    if (isCurrent()) {
      state.settlementNoteSaving = false;
      renderWorkloadSettlementNote();
    }
  }
}
function averageGpuUtilization(gpus) {
  const values = (Array.isArray(gpus) ? gpus : [])
    .filter((gpu) => gpu?.driver_available !== false)
    .map((gpu) => gpu?.utilization_percent)
    .filter((value) => value !== null && value !== undefined && value !== "" && typeof value !== "boolean")
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value >= 0);
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
}

function gpuUtilizationMetric(gpus) {
  const utilization = averageGpuUtilization(gpus);
  return utilization == null ? "—" : metric(utilization);
}

function bindAgentRows(elements) {
  elements.forEach((row) => {
    const activate = (event) => {
      if (event?.target?.closest("button, a, input, select, textarea, .fleet-node")) return;
      openAgent(row.dataset.agentId);
    };
    row.tabIndex = 0;
    row.setAttribute("aria-label", `打开设备 ${row.querySelector("strong")?.textContent || "详情"}`);
    row.addEventListener("click", activate);
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        if (event.target?.closest("button, a, input, select, textarea")) return;
        event.preventDefault();
        activate(event);
      }
    });
  });
}
function deviceIsMining(agent) {
  const status = miningStatusForAgent(agent);
  if (agent.status !== "online" || !status || status.configured === false) return false;
  // A confirmed miner may still be waiting for its first hashrate report.
  if (miningProcessIsConfirmed(status, agent)) return true;
  return ["running", "active", "degraded", "running_zero_hashrate", "running_partial_hashrate"]
    .includes(miningDisplayState(status, agent));
}

function filteredAgents() {
  const query = $("#deviceSearch").value.trim().toLowerCase();
  return state.agents.filter((agent) => {
    const searchable = [agent.name, agent.note, agent.hostname, agent.os_family, agent.platform, agent.public_ip, agent.local_ip, ...(agent.local_ip_addresses || [])].join(" ").toLowerCase();
    if (query && !searchable.includes(query)) return false;
    if (state.filter === "mining") return deviceIsMining(agent);
    if (state.filter === "not-mining") return !deviceIsMining(agent);
    return true;
  });
}

function miningStatusForAgent(agent) {
  const inventory = agent?.inventory && typeof agent.inventory === "object" ? agent.inventory : {};
  const metrics = agent?.metrics && typeof agent.metrics === "object" ? agent.metrics : {};
  const status = inventory.mining_status || metrics.mining_status || agent?.mining_status;
  return status && typeof status === "object" ? status : null;
}

function deviceFlightSheetName(status) {
  if (!status || status.configured === false) return "";
  // Renaming a saved sheet does not reapply it to the device.
  const id = typeof status.flight_sheet_id === "string" ? status.flight_sheet_id.trim() : "";
  const saved = id && state.flightSheets.find((sheet) => sheet.id === id);
  const reported = typeof status.flight_sheet_name === "string" ? status.flight_sheet_name.trim() : "";
  return saved?.name?.trim() || reported;
}

function knownPackageBytes(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function renderMinerPackageLimits() {
  const output = $("#minerPackageLimitHint");
  if (!output) return;
  const limits = state.minerPackageLimits;
  const category = limits?.native;
  const archive = knownPackageBytes(category?.max_archive_bytes);
  const free = knownPackageBytes(limits?.storage?.free_bytes);
  output.textContent = archive === null ? "尚未获取软件包大小上限；控制端会在上传或导入时检查。"
    : `压缩包上限 ${formatBytes(archive)}${free === null ? "" : `；控制端当前可用空间 ${formatBytes(free)}`}。归档预算不包含软件包运行后自行下载的数据。`;
}

function validateMinerPackageUploadSize(file) {
  const category = state.minerPackageLimits?.native;
  const limit = knownPackageBytes(category?.max_archive_bytes);
  const size = knownPackageBytes(file?.size);
  if (limit !== null && size !== null && size > limit) throw new Error(`压缩包大小 ${formatBytes(size)} 超过当前类别上限 ${formatBytes(limit)}。`);
}

function deviceRuntimePreparationReason(agent) {
  // HiveOS runtime preparation was removed in Controller 0.8.48. Historical
  // gates stay as no-ops so existing call sites keep their structure.
  void agent;
  return "";
}

function pendingMiningControlReason(agent) {
  if (state.miningRequests?.has(agent?.id) || state.miningBatchRequest?.ids?.has(agent?.id)) {
    return "正在提交矿工控制请求，请等待完成";
  }
  return (Array.isArray(state.commands) ? state.commands : []).some((command) => command.agent_id === agent?.id
    && ["stop_mining", "restart_mining"].includes(command.action) && ["queued", "dispatched", "running"].includes(command.status))
    ? "已有停止或启动挖矿任务，请等待完成" : "";
}

function miningStatusUsesHiveos(status) {
  return [status, status?.primary, status?.secondary].some((item) => item?.miner_type === "hiveos");
}

function miningProcessIsConfirmed(status, agent) {
  const raw = String(status?.state || status?.service_state || "").toLowerCase();
  if (agent?.status !== "online" || !["running", "active"].includes(raw)
      || status?.process_verified !== true || status?.process_error) return false;
  const checkedAt = Date.parse(status.checked_at);
  const heartbeatAt = Date.parse(agent.last_seen);
  const bootAt = Date.parse(agent.metrics?.boot_time);
  return Number.isFinite(checkedAt) && Number.isFinite(heartbeatAt)
    && Math.abs(Date.now() - heartbeatAt) <= 120000
    && Math.abs(heartbeatAt - checkedAt) <= 60000
    && checkedAt <= Date.now() + 30000
    && (!Number.isFinite(bootAt) || checkedAt >= bootAt);
}

function miningStatisticsLabel(status, agent) {
  const display = miningDisplayState(status, agent);
  if (agent?.status === "online" && ["stopped", "inactive"].includes(display)) return "未挖矿";
  if (["running", "active", "degraded"].includes(display)) return "已收到新鲜统计";
  if (display === "running_zero_hashrate") return "已收到新鲜统计（上报算力为 0）";
  if (display === "running_partial_hashrate") return "部分矿工算力待确认";
  return {
    warming_up: "等待首次有效统计", stale: "统计已过期", error: "统计采集失败",
    unavailable: "统计暂不可用", fresh: "统计时间待确认",
  }[String(status?.stats_state || "")] || "等待新鲜统计";
}

function miningStatusErrorMessages(status) {
  if (!status || typeof status !== "object") return [];
  const reboot = "host rebooted; managed miner was not restarted";
  const stoppedAfterBoot = status.state === "stopped" && status.process_verified === true
    && [reboot, `primary: ${reboot}; secondary: ${reboot}`, `secondary: ${reboot}; primary: ${reboot}`].includes(status.process_error);
  if (!miningStatusUsesHiveos(status)) return [
    status.error,
    stoppedAfterBoot ? null : status.process_error,
  ].filter(Boolean).map(value => String(value)
    .replaceAll("managed miner has no live process record", "运行记录与当前进程不一致")
    .replaceAll("managed miner identity is ambiguous", "发现同名进程，无法确认归属，已阻止重复启动")
    .replaceAll("managed miner PID creation time does not match", "进程创建时间与记录不符，无法确认归属")
    .replaceAll("managed miner process command line does not match", "进程启动参数与记录不符，无法确认归属")
    .replaceAll("previous managed miner API is still listening", "原矿工端口仍在监听，已阻止重复启动")
    .replaceAll("managed miner absence could not be verified", "暂时无法确认矿工已停止"));
  const messages = [];
  if (status.process_error) messages.push("矿工进程检查未通过，请采集诊断信息");
  if (status.error && !status.stats_error) messages.push("矿工状态需要检查，请采集诊断信息");
  if (status.stats_error && status.stats_error !== "stats_warming_up") messages.push(`统计采集异常：${status.stats_error}`);
  return messages;
}

function deviceMiningIdentityRows(status) {
  const details = miningHashrateDetails(status);
  const identities = details.length ? details : [
    { role: "primary" }, ...(status.secondary ? [{ role: "secondary" }] : []),
  ];
  return identities.map((detail, index) => deviceMiningTableEntry(status, miningHashrateRole(detail, index),
    null, status.hashrate_unit, { ...detail, hashrate: null, gpu_hashrates: [] }, null));
}

function deviceDiagnosticUnavailableReason(agent) {
  if (!["admin", "operator"].includes(state.user?.role)) return "需要运维人员或管理员权限";
  if (!agent || agent.status !== "online") return "设备离线，无法采集诊断信息";
  return "";
}

function minerLogUnavailableReason(agent) {
  const unavailable = deviceDiagnosticUnavailableReason(agent);
  if (unavailable) return unavailable.replace("诊断信息", "矿工日志");
  if (!agentSupportsMinerLogs(agent.agent_version)) return "需要 RigPilot Agent 0.5.1 或更高版本";
  return "";
}

function minerLogErrorMarkup(result) {
  const logs = Array.isArray(result?.logs) ? result.logs.slice(0, 8) : [];
  const errors = logs.filter((entry) => entry?.error).map((entry) => `${String(entry.source || "日志").split(/[\\/]/).pop().slice(0, 128)}：${entry.error}`);
  if (result?.error) errors.unshift(`日志采集：${result.error}`);
  return errors.length ? `<div class="miner-log-message error" role="status">${errors.map(escapeHtml).join("；")}</div>` : "";
}

function deviceAuditMatchesAgent(entry, agentId, commands) {
  if (entry?.target_type === "agent") return entry.target_id === agentId;
  if (entry?.target_type === "command") {
    const command = commands.find((item) => item.id === entry.target_id);
    if (command) return command.agent_id === agentId;
  }
  return entry?.related_agent_id === agentId
    && ["command", "remote_session", "flight_sheet", "gpu_profile"].includes(entry.target_type);
}

function deviceActivityMarkup(agent) {
  const view = state.deviceLog?.agentId === agent.id ? state.deviceLog : null;
  if (!view) return '<div class="device-activity-empty">打开运行日志后读取该设备的任务与审计记录。</div>';
  const commands = Array.isArray(view.commands) ? view.commands : [];
  const audit = Array.isArray(view.audit) ? view.audit : [];
  const canOperate = ["admin", "operator"].includes(state.user?.role);
  const commandNames = new Map(commands.map(command => [command.id, actionNames[command.action] || command.action]));
  // Counts, filters and the list all describe the same 60 most recent records.
  const entries = [
    ...commands.map(item => ({item, type: "tasks", issue: ["failed", "expired"].includes(item.status)})),
    ...audit.map(item => ({item, type: "audit", issue: /_(failed|expired|rejected|stalled)$/.test(item.action)})),
  ].map(entry => ({...entry, at: Date.parse(entry.item.created_at)}))
    .sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 60);
  const filters = {all: "全部", tasks: "任务", audit: "审计", issues: "异常"};
  const filter = Object.hasOwn(filters, view.filter) ? view.filter : "all";
  const match = (entry, key) => key === "all" || (key === "issues" ? entry.issue : entry.type === key);
  const tabs = Object.entries(filters).map(([key, label]) => {
    const count = entries.filter(entry => match(entry, key)).length;
    return `<button type="button" data-activity-filter="${key}" class="${key === "issues" && count ? "has-issues" : ""}" aria-pressed="${filter === key}">${label}<b>${count}</b></button>`;
  }).join("");
  const clock = new Intl.DateTimeFormat("zh-CN", { timeStyle: "medium", hour12: false });
  const updated = view.fetchedAt ? `最近 ${entries.length} 条 · 更新于 ${clock.format(view.fetchedAt)}` : "";
  const toolbar = `<div class="activity-toolbar">
    <div class="activity-filters" role="group" aria-label="运行日志筛选">${tabs}</div>
    <span class="activity-updated">${view.loading ? "正在更新…" : view.error ? "" : updated}</span>
  </div>`;
  const issue = view.error ? `<div class="miner-log-message warning" role="status">${escapeHtml(view.error)}</div>` : "";
  const selected = entries.filter(entry => match(entry, filter));
  if (!selected.length) {
    const message = entries.length ? `暂无${filters[filter]}${filter === "issues" ? "事件" : "记录"}`
      : view.loading ? "正在读取该设备记录…" : view.error ? "暂时无法读取记录" : "暂无任务或审计记录";
    return toolbar + issue + `<div class="device-activity-empty">${message}</div>`;
  }
  const commandResult = command => {
    const name = commandNames.get(command.id);
    const canCancel = canOperate && command.action !== "agent_update.v1" && command.status === "queued";
    const runtimeCancellable = canOperate && command.action !== "agent_update.v1"
      && RUNTIME_CANCELLABLE_ACTIONS.has(command.action)
      && ["dispatched", "running"].includes(command.status);
    const canAbandon = state.user?.role === "admin" && command.action !== "agent_update.v1"
      && agent.status === "offline" && ["dispatched", "running"].includes(command.status) && !runtimeCancellable;
    const operation = canCancel || runtimeCancellable ? "cancel" : canAbandon ? "abandon" : "";
    const control = operation
      ? `<button class="text-button danger-text" type="button" data-device-command-operation="${operation}" data-command-id="${escapeHtml(command.id)}" data-command-name="${escapeHtml(name)}" data-command-state="${escapeHtml(command.status)}">${operation === "cancel" ? "取消" : "结束遗留"}</button>`
      : "";
    return `<div class="device-activity-result"><span class="command-status ${escapeHtml(command.status)}">${escapeHtml(commandStatus(command.status))}</span>${control}</div>`;
  };
  let previousDate = "";
  const rows = selected.map(({item, type, at, issue}) => {
    const task = type === "tasks";
    const actor = task ? item.created_by : item.actor;
    const title = task ? commandNames.get(item.id) : auditNames[item.action] || item.action;
    const related = !task && item.target_type === "command" ? commandNames.get(item.target_id) : "";
    const error = task && item.error ? commandErrorMessage(item) : "";
    const time = Number.isFinite(at) ? clock.format(at) : "--:--:--";
    const date = Number.isFinite(at) ? new Date(at).toLocaleDateString("zh-CN", {year:"numeric", month:"long", day:"numeric"}) : "时间未知";
    const heading = date === previousDate ? "" : `<div class="activity-day">${date}</div>`;
    previousDate = date;
    return `${heading}<div class="device-activity-row${issue ? " has-issue" : ""}" data-activity-key="${type}-${escapeHtml(item.id)}">
      <time class="activity-clock" title="${escapeHtml(formatTime(item.created_at, false))}">${time}</time>
      <span class="device-activity-kind ${type}">${filters[type]}</span>
      <div class="activity-event"><strong>${escapeHtml(title)}</strong>${related ? `<span>${escapeHtml(related)}</span>` : ""}
        ${error ? `<small>${escapeHtml(error)}</small>` : ""}
      </div>
      <div class="activity-actor"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7" r="4"/><path d="M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2"/></svg><span>${escapeHtml(actor || "—")}</span></div>
      ${task ? commandResult(item) : ""}
    </div>`;
  }).join("");
  return toolbar + issue + `<div class="device-activity-list" tabindex="0" role="region" aria-label="设备事件，按时间倒序">${rows}</div>`;
}

function captureDeviceActivity() {
  const container = $("#deviceOperationLog");
  if (!container || state.deviceDetailTab !== "logs") return null;
  const list = $(".device-activity-list", container);
  const top = list?.getBoundingClientRect().top;
  const anchor = list?.scrollTop > 0
    ? $$(".device-activity-row", list).find(row => row.getBoundingClientRect().bottom > top) : null;
  const active = container.contains(document.activeElement) ? document.activeElement : null;
  return {scrollTop: list?.scrollTop || 0, key: anchor?.dataset.activityKey,
    offset: anchor ? anchor.getBoundingClientRect().top - top : 0, filter: active?.dataset.activityFilter,
    listFocused: list && active === list, command: active?.dataset.commandId, operation: active?.dataset.deviceCommandOperation};
}

function restoreDeviceActivity(saved) {
  if (!saved) return;
  const container = $("#deviceOperationLog");
  const list = $(".device-activity-list", container);
  if (list && saved.scrollTop) {
    const row = saved.key && $$(".device-activity-row", list).find(el => el.dataset.activityKey === saved.key);
    list.scrollTop = row ? row.getBoundingClientRect().top - list.getBoundingClientRect().top - saved.offset : saved.scrollTop;
  }
  const focus = saved.listFocused ? list : saved.filter
    ? $$("[data-activity-filter]", container).find(el => el.dataset.activityFilter === saved.filter)
    : saved.command && $$("[data-device-command-operation]", container).find(el =>
      el.dataset.commandId === saved.command && el.dataset.deviceCommandOperation === saved.operation);
  focus?.focus({preventScroll: true});
}

function renderDeviceActivity(resetScroll = false) {
  const agent = state.selectedAgent;
  const container = $("#deviceOperationLog");
  if (!agent || !container) return;
  const saved = captureDeviceActivity();
  if (saved && resetScroll) saved.scrollTop = 0;
  container.innerHTML = deviceActivityMarkup(agent);
  restoreDeviceActivity(saved);
}

async function loadDeviceActivity(agentId, { force = false } = {}) {
  if (!agentId || state.selectedAgent?.id !== agentId) return;
  const previous = state.deviceLog?.agentId === agentId ? state.deviceLog : null;
  if (previous && previous.loading) return;
  if (!force && previous && Date.now() - (previous.fetchedAt || 0) < 15000) return;
  const requestId = ++state.deviceLogRequestId;
  const authEpoch = state.authEpoch;
  state.deviceLog = { agentId, loading: true, filter: previous?.filter || "all", commands: previous?.commands || [], audit: previous?.audit || [], error: "", fetchedAt: previous?.fetchedAt || 0 };
  renderDeviceActivity();
  const query = encodeURIComponent(agentId);
  const [commandResult, auditResult] = await Promise.allSettled([
    api(`/api/commands?agent_id=${query}&limit=100&include_all_active=true`),
    api(`/api/audit?agent_id=${query}&limit=100`),
  ]);
  if (requestId !== state.deviceLogRequestId || authEpoch !== state.authEpoch || state.selectedAgent?.id !== agentId) return;
  const commands = commandResult.status === "fulfilled" && Array.isArray(commandResult.value)
    ? commandResult.value.filter((item) => item?.agent_id === agentId) : previous?.commands || [];
  const audit = auditResult.status === "fulfilled" && Array.isArray(auditResult.value)
    ? auditResult.value.filter((entry) => deviceAuditMatchesAgent(entry, agentId, commands)) : previous?.audit || [];
  const failures = [commandResult, auditResult].filter((item) => item.status === "rejected");
  state.deviceLog = { agentId, loading: false, filter: state.deviceLog.filter, commands, audit, fetchedAt: Date.now(),
    error: failures.length ? (previous?.fetchedAt ? "部分记录未能刷新，已保留上次读取的内容。" : "部分设备日志暂不可用，请稍后重试。") : "" };
  renderDeviceActivity();
}

function minerLogSectionMarkup(agent) {
  const canOperate = ["admin", "operator"].includes(state.user?.role);
  const reason = minerLogUnavailableReason(agent);
  return `<section class="drawer-section device-detail-logs">
    <div class="activity-head">
      <h4><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11a9 9 0 1 1 2.4 7.2M3 5v6h6M12 7v5l3 2"/></svg>运行日志</h4>
      <div class="activity-actions">
        <button class="btn btn-secondary" type="button" id="refreshDeviceLog" aria-label="刷新运行日志" title="刷新运行日志"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5m-4 5a8 8 0 0 0 14 4l3-3m0 5v-5h-5"/></svg></button>
        ${canOperate ? `<button class="btn btn-primary" type="button" data-live-miner-logs title="${escapeHtml(reason || "打开后持续读取矿工输出，关闭窗口即停止采集")}"${reason ? " disabled" : ""}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 6 6 6-6 6m9 0h7"/></svg>实时矿工日志</button>` : ""}
      </div>
    </div>
    ${canOperate && reason ? `<div class="miner-log-message warning">${escapeHtml(reason)}</div>` : ""}
    <div id="deviceOperationLog">${deviceActivityMarkup(agent)}</div>
  </section>`;
}

function flightTargetEligibility(agent, sheet) {
  if (!["admin", "operator"].includes(state.user?.role)) return { eligible: false, reason: "需要运维人员或管理员权限", warning: "" };
  if (!sheet) return { eligible: false, reason: "请明确选择飞行表", warning: "" };
  const issue = flightSheetVersionIssue(sheet);
  if (issue) return { eligible: false, reason: issue, warning: "" };
  if (sheet.miner_type === "hiveos") {
    return { eligible: false, reason: "HiveOS 已于控制端 0.8.48 停止支持；此历史飞行表不可下发", warning: "" };
  }
  if (sheet.miner_type === "imported") {
    const adapter = importedByProfile(sheet.miner_profile);
    const reason = importedDeviceIssue(agent, adapter, sheet.extra_config, sheet.secondary);
    const mode = sheet.secondary ? (sheet.secondary_mode === "independent" ? "独立双挖" : "同进程双挖") : "原生运行";
    return {eligible: !reason, reason, warning: reason ? "" : `适配脚本 · ${adapter.name} ${adapter.release} · ${adapter.algorithm} · ${mode}`};
  }
  return { eligible: true, reason: "", warning: "" };
}

// Bind each visible option to the controller's snapshot. A heartbeat can
// change device counts without changing the configuration being confirmed.
function syncFlightChoices(batch, reset = false) {
  const select = $(batch ? "#flightBatchApplySheet" : "#deploySelect");
  const id = reset ? "" : select.value;
  const revisions = new Map();
  const markup = '<option value="">请选择飞行表</option>' + state.flightSheets.map(sheet => {
    const revision = sheet.dispatch_revision;
    const issue = batch ? flightSheetVersionIssue(sheet) : flightTargetEligibility(state.selectedAgent, sheet).reason;
    const reason = issue || (!/^[0-9a-f]{64}$/.test(revision || "") ? "缺少配置版本，请刷新" : "");
    if (!reason) revisions.set(sheet.id, revision);
    const label = [sheet.name, sheet.coin + (sheet.secondary?.coin ? " + " + sheet.secondary.coin : ""), reason].filter(Boolean);
    return `<option value="${escapeHtml(sheet.id)}"${reason ? " disabled" : ""}>${escapeHtml(label.join(" · "))}</option>`;
  }).join("");
  const previous = select.flightChoices;
  const stale = id && (!revisions.has(id) || previous?.revisions.get(id) !== revisions.get(id));
  if (reset || stale || previous?.markup !== markup) {
    select.innerHTML = markup;
    select.value = stale ? "" : id;
  }
  select.flightChoices = {markup, revisions};
  if (stale) {
    if (batch) {
      clearFlightBatchResults();
      $("#flightBatchApplyAgents").innerHTML = '<div class="batch-choice-empty">重新选择飞行表后，请再次勾选设备。</div>';
    }
    $(batch ? "#flightBatchApplyError" : "#deployError").textContent = "原飞行表已变更或不可用，请重新选择并确认。";
  }
  return revisions.get(select.value) || "";
}

function syncDeploySelection() {
  const agent = state.agents.find((item) => item.id === state.selectedAgent?.id) || state.selectedAgent;
  const pending = state.flightRequests.has(state.deployAgentId);
  const revision = syncFlightChoices(false);
  const sheet = state.flightSheets.find((item) => item.id === $("#deploySelect").value);
  const eligibility = state.deployAgentId !== agent?.id
    ? {eligible: false, reason: "目标设备已变化，请重新打开下发窗口", warning: ""}
    : flightTargetEligibility(agent, sheet);
  $("#deploySelect").disabled = pending;
  $("#submitDeployButton").disabled = pending || !revision || !eligibility.eligible;
  $("#submitDeployButton").textContent = pending ? "提交中…" : "确认下发";
  const message = pending ? "此设备正在提交飞行表，关闭窗口不会取消已提交的请求。"
    : eligibility.reason || eligibility.warning;
  $("#deployWarning").classList.toggle("hidden", !message);
  $("#deployWarningText").textContent = message;
  return { ...eligibility, revision, eligible: eligibility.eligible && !!revision && !pending };
}

function miningControlPresentation(agent, status, miningState) {
  if (agent?.status !== "online") {
    return {
      label: "状态未确认",
      className: "disabled",
      stopActive: false,
      stopReason: "设备离线，无法确认矿工进程状态",
    };
  }
  const verifiedRunning = miningProcessIsConfirmed(status, agent);
  const stateValue = String(miningState || "unknown").toLowerCase();
  const states = {
    running: ["进程运行 · 上报有算力", "", true, ""],
    active: ["进程运行 · 上报有算力", "", true, ""],
    degraded: ["部分矿工运行", "warning", true, ""],
    running_zero_hashrate: ["进程运行 · 上报暂无算力", "warning", true, ""],
    running_partial_hashrate: ["部分矿工算力待确认", "warning", true, ""],
    starting: ["正在启动", "warning", true, ""],
    stopping: ["正在停止", "warning", true, ""],
    stopped: ["未挖矿", "disabled", false, "挖矿已经停止"],
    inactive: ["未挖矿", "disabled", false, "挖矿已经停止"],
    not_configured: ["未配置", "disabled", false, "设备尚未应用飞行表"],
    stale: ["未挖矿 · 状态残留", "warning", false, "无法确认旧运行记录对应的进程"],
    process_conflict: ["矿工进程异常", "danger", false, "请先核实进程归属，避免误停或重复启动"],
    failed: ["未挖矿 · 运行失败", "warning", false, "矿工启动失败，当前没有可停止的矿工进程"],
    error: ["未挖矿 · 状态异常", "warning", false, "矿工状态异常，当前没有已确认的矿工进程"],
    unknown: ["状态未知", "disabled", false, "尚未确认矿工进程状态"],
  };
  if (["running_no_stats", "running_attention"].includes(stateValue)) {
    return { label: stateValue === "running_attention" ? "进程运行 · 状态待确认" : `进程运行 · ${miningStatisticsLabel(status, agent)}`,
      className: "warning", stopActive: verifiedRunning, stopReason: verifiedRunning ? "" : "进程证据已过期，请先刷新状态" };
  }
  if (stateValue === "unconfirmed") {
    return verifiedRunning
      ? { label: "运行中 · 算力未确认", className: "warning", stopActive: true, stopReason: "" }
      : { label: "状态未确认", className: "warning", stopActive: false, stopReason: "尚未确认矿工进程正在运行" };
  }
  const [label, className, stopActive, stopReason] = states[stateValue] || states.unknown;
  return { label, className, stopActive, stopReason };
}

function scriptRestartIssue(agent, status) {
  const id = status?.flight_sheet_id;
  const sheet = id && state.flightSheets?.find(row => row.id === id);
  const route = status?.runtime_adapters?.primary || status?.runtime_adapter;
  if (sheet?.miner_type !== "imported" && status?.miner_type !== "imported" && route?.source !== "imported") return "";
  if (sheet?.script_retired) return "旧适配已停用，仍可安全停止当前进程";
  if (!sheet || sheet.miner_type !== "imported") return "无法确认原适配脚本，请重新核对飞行表";
  const issue = importedFlightIssue(sheet);
  if (issue) return issue;
  const adapter = importedByProfile(sheet.miner_profile);
  if (route && (route.source !== "imported" || route.adapter_id !== adapter.id || route.script_version !== adapter.script_version)) {
    return "当前脚本与运行记录不一致，请核对并重新应用飞行表";
  }
  const second = status?.runtime_adapters?.secondary;
  if (second && (sheet.secondary?.miner_type === "imported" || second.source === "imported")) {
    const peer = importedByProfile(sheet.secondary?.miner_profile);
    if (!peer || second.source !== "imported" || second.adapter_id !== peer.id || second.script_version !== peer.script_version) {
      return "第二矿工运行记录与脚本不一致，请重新应用飞行表";
    }
  }
  return importedDeviceIssue(agent, adapter, sheet.extra_config, sheet.secondary);
}

function miningControlButtons(agent) {
  const canOperate = state.user?.role === "operator" || state.user?.role === "admin";
  const miningStatus = miningStatusForAgent(agent);
  const configured = miningStatus?.configured === true;
  const miningState = configured ? miningDisplayState(miningStatus, agent) : "not_configured";
  const presentation = miningControlPresentation(agent, miningStatus, miningState);
  const stateTitle = [
    miningStateLabel(miningState),
    ...miningStatusErrorMessages(miningStatus),
  ].filter(Boolean).map(String).join("；");
  const cardLabel = agent.status === "online" && ["running", "active"].includes(miningState)
    ? `<span class="fleet-state-long">${escapeHtml(presentation.label)}</span><span class="fleet-state-short">挖矿中</span>` : escapeHtml(presentation.label);
  const stateMarkup = `<span class="status-pill mining-list-state ${presentation.className}" title="${escapeHtml(stateTitle)}">${cardLabel}</span>`;
  if (!canOperate) return stateMarkup;
  const hasPendingControl = Boolean(pendingMiningControlReason(agent));
  let unavailable = "";
  if (agent.status !== "online") unavailable = "设备离线，无法下发矿工控制任务";
  else if (!agentSupportsMiningControl(agent.agent_version)) unavailable = "需要 RigPilot Agent 0.5.2 或更高版本";
  else if (!configured) unavailable = "设备尚未应用飞行表";
  else if (hasPendingControl) unavailable = "已有停止或重启挖矿任务正在执行";
  const stopUnavailable = unavailable || (!presentation.stopActive ? presentation.stopReason : "");
  const restartUnavailable = unavailable || (miningState === "process_conflict" && presentation.stopReason)
    || (miningStatusUsesHiveos(miningStatus) ? "HiveOS 已停止支持，不能重启该矿工" : scriptRestartIssue(agent, miningStatus));
  const button = (action, label, disabledReason, className = "") => `<button class="text-button mining-control-button ${className}" type="button" data-mining-action="${action}" data-agent-id="${escapeHtml(agent.id)}" data-agent-name="${escapeHtml(agent.name)}"${disabledReason ? ` disabled title="${escapeHtml(disabledReason)}"` : ""}>${label}</button>`;
  return stateMarkup
    + button("stop_mining", "停止挖矿", stopUnavailable, "danger-text")
    + button("restart_mining", "重启挖矿", restartUnavailable);
}

function hasHashrateAmount(value) {
  return ["number", "string"].includes(typeof value)
    && (typeof value !== "string" || value.trim() !== "")
    && Number.isFinite(Number(value))
    && Number(value) >= 0;
}

function miningHashrateDetails(status) {
  const details = Array.isArray(status?.hashrate_details)
    ? status.hashrate_details.filter((detail) => detail && typeof detail === "object")
    : [];
  const rows = details.slice();
  if (!rows.length) {
    const rates = status?.hashrate;
    if (rates && typeof rates === "object" && !Array.isArray(rates)) {
      for (const role of ["primary", "secondary"]) {
        if (Object.prototype.hasOwnProperty.call(rates, role)) {
          rows.push({ role, hashrate: rates[role] });
        }
      }
      if (!rows.length && ["now", "current", "total", "total_hashrate"].some((key) => Object.prototype.hasOwnProperty.call(rates, key))) {
        rows.push({ role: "primary", hashrate: rates });
      }
    } else if (rates !== undefined && rates !== null) {
      rows.push({ role: "primary", hashrate: rates });
    }
  }
  for (const role of ["primary", "secondary"]) {
    if (status?.[role] && !rows.some((detail, index) => miningHashrateRole(detail, index) === role)) {
      rows.push({ role, hashrate: null });
    }
  }
  return rows;
}

function miningHashrateRole(detail, index) {
  return String(detail.role || (["primary", "secondary"][index] || `algorithm_${index + 1}`)).trim().toLowerCase();
}

function miningHashrateObservedValue(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const key = ["now", "current", "total", "total_hashrate"].find((name) => Object.prototype.hasOwnProperty.call(value, name));
    value = key ? value[key] : null;
  }
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function miningHashrateDetailIsFresh(status, detail, agent = null) {
  // Older Agents only timestamp the aggregate. An explicit per-role timestamp
  // must stand on its own, including null; a fresh CPU sample cannot refresh it.
  if (!Object.prototype.hasOwnProperty.call(detail || {}, "stats_updated_at")) return true;
  const sampledAt = typeof detail.stats_updated_at === "string" ? Date.parse(detail.stats_updated_at) : NaN;
  const checkedAt = Date.parse(status?.checked_at);
  const bootAt = Date.parse(agent?.metrics?.boot_time);
  return Number.isFinite(sampledAt) && Number.isFinite(checkedAt)
    && sampledAt <= checkedAt + 30000 && checkedAt - sampledAt <= 30000
    && (!Number.isFinite(bootAt) || sampledAt >= bootAt);
}

function deviceHashrateRoleLabel(role) {
  const numbered = String(role || "").match(/^algorithm_(\d+)$/);
  return numbered ? `算法 ${numbered[1]}` : "";
}

function deviceMiningMinerIdentity(process, detail, status, role) {
  const hasSecondary = Boolean(status?.secondary)
    || (Array.isArray(status?.hashrate_details) && status.hashrate_details.some((item) => item?.role === "secondary"))
    || hasHashrateAmount(status?.hashrate?.secondary);
  const single = !hasSecondary && role !== "secondary";
  const leg = process || (single ? status?.primary : null);
  const reportedPackage = leg?.miner_package;
  const type = String(detail?.miner_type || leg?.miner_type || (single ? status?.miner_type : "") || "");
  const imported = type === "imported" ? importedByProfile(leg?.miner_profile) : null;
  const hiveos = type === "hiveos";
  const name = String(detail?.miner_name || leg?.miner_name || (single ? status?.miner_name : "")
    || reportedPackage?.name || imported?.name || minerPackageTypeLabel(type) || type || "矿工未上报").trim();
  const usable = (value) => typeof value === "string" && value.trim() && value.length <= 120
    && !/[\x00-\x1f\x7f]/.test(value) && !/^(?:sha256[-:]|[a-f0-9]{64}$)/i.test(value.trim())
    && !/^(?:unknown|null|undefined|n\/a|--|未上报)$/i.test(value.trim());
  const runtime = [detail?.version_source === "hiveos_stats" ? detail?.miner_version : "", leg?.miner_version, single ? status?.miner_version : "", detail?.miner_version].find(usable);
  const packageVersion = reportedPackage?.version || imported?.release;
  const version = runtime || (hiveos ? "" : usable(packageVersion) ? packageVersion : "");
  const origin = runtime ? "runtime" : version ? "package" : "unknown";
  return { name: hiveos ? name.replace(/_custom$/i, "") : name, version: String(version).trim(), origin, hiveos };
}

function hashrateToHps(value, unit) {
  if (!hasHashrateAmount(value)) return null;
  const normalizedUnit = String(unit || "H/s").replaceAll(" ", "").toLowerCase();
  const unitIndex = HASHRATE_UNITS.findIndex((candidate) => candidate.toLowerCase() === normalizedUnit);
  return unitIndex < 0 ? null : Number(value) * (1000 ** unitIndex);
}

function fullGpuPciAddress(value) {
  const match = String(value || "").trim().toLowerCase().match(/^([0-9a-f]{4}|[0-9a-f]{8}):([0-9a-f]{2}):([0-9a-f]{2})\.([0-7])$/);
  if (!match) return "";
  const domain = Number.parseInt(match[1], 16);
  if (domain > 65535) return "";
  return `${domain.toString(16).padStart(4, "0")}:${match[2]}:${match[3]}.${match[4]}`;
}

function gpuReportedVendor(gpu) {
  const vendor = String(gpu?.vendor || "").trim().toLowerCase();
  return ["nvidia", "amd"].includes(vendor) ? vendor : "";
}

function gpuDisplayIdentity(gpu) {
  if (gpuReportedVendor(gpu) === "amd") {
    const displayIndex = gpu?.display_index;
    return Number.isInteger(displayIndex) && displayIndex >= 0 ? `GPU ${displayIndex}` : `PCI ${fullGpuPciAddress(gpu?.pci_bus_id) || "未上报"}`;
  }
  const index = gpuMetricIndex(gpu);
  return index === null ? `PCI ${fullGpuPciAddress(gpu?.pci_bus_id) || "未上报"}` : `Index ${index}`;
}

function gpuHashrateReadingIndex(reading) {
  const value = reading?.index;
  const numeric = typeof value === "string" && /^\d+$/.test(value.trim())
    ? Number(value.trim())
    : value;
  return Number.isInteger(numeric) && numeric >= 0 ? numeric : null;
}

function detailSharesGpuIndices(status, detail, indices) {
  const target = new Set(indices);
  const details = Array.isArray(status?.hashrate_details) ? status.hashrate_details : [];
  return details.some((candidate) => candidate !== detail
    && Array.isArray(candidate?.gpu_hashrates)
    && candidate.gpu_hashrates.some((reading) => target.has(gpuHashrateReadingIndex(reading))));
}

function formatHashrateEfficiency(hpsPerWatt) {
  const formatted = formatHashrateAmount(hpsPerWatt, "H/s");
  return formatted === "—" ? "" : formatted.replace(/H\/s$/, "H/s/W");
}

function deviceHashrateEfficiency(agent, status, detail) {
  const readings = Array.isArray(detail?.gpu_hashrates) ? detail.gpu_hashrates : [];
  if (!readings.length) return null;
  const detailHashrateHps = hashrateToHps(
    detail?.hashrate,
    detail?.hashrate_unit || status?.hashrate_unit,
  );
  if (detailHashrateHps === null) return null;
  const indices = readings.map(gpuHashrateReadingIndex);
  if (indices.some((index) => index === null) || new Set(indices).size !== indices.length) return null;
  // A board shared by two algorithm rows has no trustworthy per-algorithm
  // power attribution. Omit the ratio instead of counting the same watts twice.
  if (detailSharesGpuIndices(status, detail, indices)) return null;
  const gpus = Array.isArray(agent?.metrics?.gpus) ? agent.metrics.gpus : [];
  let totalHashrateHps = 0;
  let totalPowerW = 0;
  for (let position = 0; position < readings.length; position += 1) {
    const reading = readings[position];
    const hashrateHps = hashrateToHps(
      reading.hashrate,
      reading.hashrate_unit || detail.hashrate_unit || status?.hashrate_unit,
    );
    const matches = gpus.filter((gpu) => gpuMetricIndex(gpu) === indices[position]);
    if (hashrateHps === null || matches.length !== 1) return null;
    const rawPower = matches[0]?.power_w;
    const powerW = Number(rawPower);
    if (rawPower === null || rawPower === undefined || rawPower === ""
        || typeof rawPower === "boolean" || !Number.isFinite(powerW) || powerW <= 0) return null;
    totalHashrateHps += hashrateHps;
    totalPowerW += powerW;
  }
  if (!Number.isFinite(totalHashrateHps) || !Number.isFinite(totalPowerW) || totalPowerW <= 0) return null;
  // Do not calculate efficiency from a partial per-GPU sample while showing a
  // different total hashrate. Allow only a small rounding tolerance.
  const hashrateDifference = Math.abs(totalHashrateHps - detailHashrateHps);
  const hashrateTolerance = Math.max(1, Math.abs(detailHashrateHps) * 0.02);
  if (hashrateDifference > hashrateTolerance) return null;
  const label = formatHashrateEfficiency(totalHashrateHps / totalPowerW);
  if (!label) return null;
  const powerLabel = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(totalPowerW);
  return {
    label,
    title: `${formatHashrateAmount(totalHashrateHps, "H/s")} ÷ ${powerLabel} W（逐卡 GPU 实时功耗）`,
  };
}

function deviceMiningTableEntry(status, role, value, unit, detail = {}, agent = null) {
  const process = role === "primary" || role === "secondary" ? status?.[role] : null;
  const coin = String(detail.coin || process?.coin || status?.coin || "").trim().toUpperCase();
  const algorithm = String(detail.algorithm || process?.algorithm || status?.algorithm || "").trim();
  const minerIdentity = deviceMiningMinerIdentity(process, detail, status, role);
  return {
    coin: coin || "—",
    algorithm,
    miner: minerIdentity.version && !minerIdentity.name.toLowerCase().includes(minerIdentity.version.toLowerCase())
      ? `${minerIdentity.name} ${minerIdentity.version}` : minerIdentity.name,
    minerIdentity,
    roleLabel: deviceHashrateRoleLabel(role),
    amount: hasHashrateAmount(value) ? formatHashrateAmount(value, unit) : "--",
    hashrateHps: hashrateToHps(value, unit),
    sourceRole: role,
    efficiency: hasHashrateAmount(value) ? deviceHashrateEfficiency(agent, status, detail) : null,
  };
}

function deviceTableMiningSnapshot(agent) {
  const status = miningStatusForAgent(agent);
  if (!status) return { rows: [], placeholder: "--" };
  const miningState = miningDisplayState(status, agent);
  if (agent?.status !== "online") {
    return { rows: [], placeholder: "--" };
  }
  if (status.configured === false || miningState === "not_configured") {
    return { rows: [], placeholder: "未配置" };
  }
  if (["stopped", "inactive", "stale", "failed", "error"].includes(miningState)) {
    return { rows: [], placeholder: "未挖矿" };
  }
  if (miningState && !["running", "active", "degraded", "running_zero_hashrate", "running_partial_hashrate"].includes(miningState)) {
    if (["unconfirmed", "running_no_stats", "running_attention"].includes(miningState)) return { rows: deviceMiningIdentityRows(status), placeholder: "--" };
    return { rows: [], placeholder: "--" };
  }
  const details = miningHashrateDetails(status);
  const rows = details.map((detail, index) => deviceMiningTableEntry(
    status,
    miningHashrateRole(detail, index),
    miningHashrateDetailIsFresh(status, detail, agent) ? miningHashrateObservedValue(detail.hashrate) : null,
    detail.hashrate_unit || status.hashrate_unit,
    detail,
    agent,
  ));
  return { rows: rows.length ? rows : deviceMiningIdentityRows(status), placeholder: "--" };
}

function deviceMiningColumnMarkup(snapshot, column) {
  if (!snapshot.rows.length) {
    return `<span class="device-mining-empty device-hashrate-empty">${escapeHtml(snapshot.placeholder)}</span>`;
  }
  const rows = snapshot.rows.map((row) => {
    const identity = [row.roleLabel, row.coin, row.algorithm].filter(Boolean).join(" · ");
    if (column === "coin") {
      return `<span class="device-mining-row device-mining-coin" title="${escapeHtml(identity)}"><strong>${escapeHtml(row.coin)}</strong></span>`;
    }
    if (column === "miner") {
      const miner = row.minerIdentity || { name: row.miner, version: "", origin: "unknown", hiveos: false };
      const version = miner.version || "版本未上报";
      const description = miner.origin === "source" ? "已绑定软件包的来源版本；设备未上报有效运行版本" : miner.origin === "runtime" ? "设备上报的运行或统计版本" : "已绑定软件包版本";
      const versionTitle = `${version}；${description}`;
      return `<span class="device-mining-row device-mining-miner" title="${escapeHtml(miner.name)}"><strong>${escapeHtml(miner.name)}</strong><span class="device-mining-miner-version"><span title="${escapeHtml(versionTitle)}">${escapeHtml(version)}</span>${miner.hiveos ? '<span class="hiveos-badge">HiveOS</span>' : ""}</span></span>`;
    }
    const efficiencyTitle = row.efficiency?.title || "缺少可核验的逐卡功耗，暂不估算能效";
    const efficiencyLabel = row.efficiency?.label || "—";
    return `<span class="device-mining-row device-mining-hashrate" title="${escapeHtml(identity)}"><strong>${escapeHtml(row.amount)}</strong><em title="${escapeHtml(efficiencyTitle)}">能效 ${escapeHtml(efficiencyLabel)}</em></span>`;
  });
  return `<div class="device-mining-list device-mining-${column}-list">${rows.join("")}</div>`;
}


function agentReleaseMatchesDevice(agent, release) {
  if (!agent || release?.deployable !== true || release?.update_protocol !== "agent_update.v1") return false;
  const osValue = String(agent.os_family || "").toLowerCase();
  const os = ["windows", "win", "win32"].includes(osValue)
    ? "windows"
    : ["linux", "ubuntu", "debian"].includes(osValue) ? "linux" : "";
  const platform = String(release.platform || "").toLowerCase();
  if (!os || os !== platform) return false;
  const architecture = String(agent.inventory?.architecture || "").toLowerCase().replaceAll("-", "_");
  const releaseArchitecture = String(release.architecture || "").toLowerCase().replaceAll("-", "_");
  const x64Aliases = ["amd64", "x86_64", "x64"];
  return x64Aliases.includes(architecture) && x64Aliases.includes(releaseArchitecture);
}

function latestCompatibleAgentRelease(agent) {
  return state.agentReleases
    .filter((release) => agentReleaseMatchesDevice(agent, release) && compareAgentVersions(release.version, agent.agent_version) > 0)
    .sort((left, right) => compareAgentVersions(right.version, left.version) || 0)[0] || null;
}

function agentBootstrapLabel(agent) {
  const diagnostic = agent?.inventory?.agent_update_readiness;
  if (diagnostic?.reason === "bootstrap_pair_mismatch") {
    return "Bootstrap 组件不匹配 · 需本地维护";
  }
  if (diagnostic?.reason === "bootstrap_maintenance") return "Bootstrap 本地维护中";
  const bootstrap = agent?.inventory?.agent_update_readiness?.bootstrap;
  // The default metadata has no measurements when an early policy or ACL check failed.
  if (diagnostic?.available === false && bootstrap && !bootstrap.launcher?.sha256 && !bootstrap.updater?.sha256) {
    return "Bootstrap 未核实 · 更新未就绪";
  }
  if (!bootstrap || typeof bootstrap !== "object"
      || ((bootstrap.schema_version !== 1 || bootstrap.protocol !== "agent_bootstrap.v1")
        && (bootstrap.schema_version !== 2 || bootstrap.protocol !== "agent_bootstrap.v2"))) return "";
  const launcherVersion = Number.isInteger(bootstrap.launcher?.protocol_version)
    ? bootstrap.launcher.protocol_version : null;
  const updaterVersion = Number.isInteger(bootstrap.updater?.protocol_version)
    ? bootstrap.updater.protocol_version : null;
  const components = [
    launcherVersion === null ? "" : `启动器 v${launcherVersion}`,
    updaterVersion === null ? "" : `更新器 v${updaterVersion}`,
  ].filter(Boolean).join(" / ");
  return `Bootstrap v${bootstrap.schema_version}${components ? ` · ${components}` : ""}`;
}

function agentGpuDriverLabel(agent) {
  const gpus = Array.isArray(agent?.metrics?.gpus) ? agent.metrics.gpus : [];
  const versions = [];
  const seen = new Set();
  for (const gpu of gpus) {
    const version = typeof gpu?.driver_version === "string" ? gpu.driver_version.trim() : "";
    const vendor = gpuReportedVendor(gpu);
    const vendorLabel = vendor === "nvidia" ? "NVIDIA" : vendor === "amd" ? "AMD" : "厂商未确认";
    const key = `${vendor}:${version.toLowerCase()}`;
    if (!version || seen.has(key)) continue;
    seen.add(key);
    versions.push(`${vendorLabel} ${version}`);
  }
  return versions.length ? `显卡驱动 ${versions.join(" / ")}` : "";
}

function agentUpdateProgress(agent) {
  if (!agent || state.user?.role !== "admin") return null;
  let pending = state.agentUpdateRequests[agent.id];
  if (pending && pending.authEpoch !== state.authEpoch) {
    delete state.agentUpdateRequests[agent.id];
    pending = null;
  }
  const jobs = Array.isArray(state.agentUpdates) ? state.agentUpdates
    .filter((update) => update?.agent_id === agent.id)
    .sort((left, right) => {
      const byTime = String(right.created_at || "").localeCompare(String(left.created_at || ""));
      return byTime || String(right.command_id || "").localeCompare(String(left.command_id || ""));
    }) : [];
  const latest = jobs[0] || null;
  const age = pending ? Date.now() - pending.startedAt : Infinity;
  if (pending?.status === "requesting") {
    return age < 60_000 ? pending : { ...pending, status: "verifying" };
  }
  if (pending?.status === "queued") {
    const ownJob = jobs.find((job) => job.command_id === pending.commandId);
    const laterJob = latest && latest.command_id !== pending.commandId
      && pending.serverCreatedAt && String(latest.created_at || "") > pending.serverCreatedAt;
    if (ownJob || laterJob) {
      delete state.agentUpdateRequests[agent.id];
      pending = null;
    } else {
      return age < 30 * 60_000 ? pending : { ...pending, status: "verifying" };
    }
  }
  if (pending?.status === "request_failed") {
    const activeJob = latest && ["queued", "dispatched", "activating"].includes(latest.status);
    if (!activeJob && age < 90_000) return pending;
    delete state.agentUpdateRequests[agent.id];
    pending = null;
  }
  if (pending) delete state.agentUpdateRequests[agent.id];
  if (!latest) return null;
  const active = ["queued", "dispatched", "activating"].includes(latest.status);
  const recordedAt = Date.parse(latest.completed_at || latest.updated_at || latest.created_at || "");
  if (!active && (!Number.isFinite(recordedAt) || Date.now() - recordedAt > 24 * 60 * 60_000)) return null;
  return {
    status: latest.status,
    targetVersion: latest.target_version,
    commandId: latest.command_id,
    error: latest.error || "",
    heartbeatCount: Number(latest.target_heartbeat_count) || 0,
    stalled: latest.status === "activating" && Boolean(latest.stalled_at),
    stalledAt: latest.stalled_at || "",
  };
}

const agentUpdateDismissKey = "rigpilot_agent_update_dismissed_v1";

function agentUpdateIsTerminal(update) {
  return Boolean(update?.commandId)
    && ["succeeded", "failed", "cancelled", "expired"].includes(update.status);
}

function agentUpdateDismissalSignature(update) {
  return JSON.stringify([update.commandId, update.status, update.targetVersion || ""]);
}

function dismissedAgentUpdates() {
  const username = state.user?.username || "";
  const memory = state.agentUpdateDismissals[username] || {};
  try {
    const value = JSON.parse(localStorage.getItem(`${agentUpdateDismissKey}:${username}`) || "{}");
    const stored = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    return { ...stored, ...memory };
  } catch {
    return { ...memory };
  }
}

function persistAgentUpdateDismissals(dismissed) {
  const username = state.user?.username || "";
  state.agentUpdateDismissals[username] = dismissed;
  try {
    localStorage.setItem(`${agentUpdateDismissKey}:${username}`, JSON.stringify(dismissed));
  } catch {
    // Keep the signed-in user's preference even if browser storage is unavailable.
  }
}

function agentUpdateIsDismissed(agent, update) {
  return agentUpdateIsTerminal(update)
    && dismissedAgentUpdates()[agent.id] === agentUpdateDismissalSignature(update);
}

function dismissAgentUpdate(agentId, commandId) {
  const agent = state.agents.find((item) => item.id === agentId);
  const update = agentUpdateProgress(agent);
  if (!agentUpdateIsTerminal(update) || update.commandId !== commandId) return;
  const dismissed = dismissedAgentUpdates();
  dismissed[agent.id] = agentUpdateDismissalSignature(update);
  persistAgentUpdateDismissals(dismissed);
  renderDevices();
  if (state.selectedAgent?.id === agent.id) renderDrawer(agent);
}

function dismissibleAgentUpdates() {
  return state.agents.flatMap((agent) => {
    const update = agentUpdateProgress(agent);
    return agentUpdateIsTerminal(update) && !agentUpdateIsDismissed(agent, update)
      ? [{ agent, update }] : [];
  });
}

function bindAgentUpdateDismiss(root = document) {
  $$('[data-dismiss-agent-update]', root).forEach((button) => button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    dismissAgentUpdate(button.dataset.dismissAgentUpdate, button.dataset.dismissAgentUpdateCommand);
  }));
}

function agentUpdateStatusMarkup(agent) {
  const update = agentUpdateProgress(agent);
  if (!update || agentUpdateIsDismissed(agent, update)) return "";
  const stalled = update.status === "activating" && update.stalled;
  const text = {
    requesting: "正在提交更新请求",
    queued: "更新排队",
    verifying: "更新状态待核对",
    dispatched: "更新包已下发",
    activating: stalled ? "升级疑似卡滞（新版已回滚或未运行）" : "升级并回连中",
    succeeded: "更新成功",
    failed: "更新失败",
    request_failed: "更新请求失败",
    cancelled: "更新已取消",
    expired: "更新回连超时",
  }[update.status] || "更新状态待确认";
  const target = String(update.targetVersion || "未知版本");
  const detail = update.status === "activating"
    ? stalled
      ? " · 已等待回滚上报或超时清算"
      : ` · 稳定心跳 ${Math.min(update.heartbeatCount || 0, 2)}/2`
    : "";
  // Surface the Agent-reported failure reason (0.8.54+ reports explicit
  // causes such as insufficient disk space) directly in the chip instead of
  // hiding it behind the tooltip, so retries are an informed decision.
  const errorText = ["failed", "request_failed", "expired"].includes(update.status) && update.error
    ? ` · ${update.error}` : "";
  const visibleError = errorText.length > 60 ? `${errorText.slice(0, 60)}…` : errorText;
  const hint = `${text} · 目标 Agent ${target}${detail}${update.error ? ` · ${update.error}` : ""}`;
  const tone = stalled || ["failed", "request_failed", "expired"].includes(update.status) ? "failed"
    : update.status === "succeeded" ? "succeeded" : "progress";
  const dismiss = agentUpdateIsTerminal(update)
    ? `<button type="button" data-dismiss-agent-update="${escapeHtml(agent.id)}" data-dismiss-agent-update-command="${escapeHtml(update.commandId)}" aria-label="关闭${escapeHtml(text)}提示" title="关闭提示">×</button>` : "";
  return `<span class="agent-update-state ${tone}" title="${escapeHtml(hint)}" aria-label="${escapeHtml(hint)}"><span>${escapeHtml(text)} <b>${escapeHtml(target)}</b>${visibleError ? `<small>${escapeHtml(visibleError)}</small>` : ""}</span>${dismiss}</span>`;
}

function agentVersionCellMarkup(agent) {
  const version = escapeHtml(agent.agent_version || "未知");
  const bootstrap = agentBootstrapLabel(agent);
  const gpuDriver = agentGpuDriverLabel(agent);
  const versionMarkup = `<span class="agent-version-cell">Agent ${version}</span>`
    + (bootstrap ? `<span class="agent-bootstrap-version">${escapeHtml(bootstrap)}</span>` : "")
    + (gpuDriver ? `<span class="agent-gpu-driver-version">${escapeHtml(gpuDriver)}</span>` : "");
  const update = agentUpdateProgress(agent);
  if (update && ["requesting", "queued", "verifying", "dispatched", "activating"].includes(update.status)) {
    return `<div class="agent-version-stack">${versionMarkup}<span class="agent-update-target">目标 Agent ${escapeHtml(update.targetVersion || "未知版本")}</span></div>`;
  }
  const release = state.user?.role === "admin" ? latestCompatibleAgentRelease(agent) : null;
  if (!release) return bootstrap || gpuDriver
    ? `<div class="agent-version-stack">${versionMarkup}</div>`
    : versionMarkup;
  const eligibility = agentUpdateEligibility(agent, release);
  if (!eligibility.eligible) {
    if (eligibility.localMaintenance) {
      return `<div class="agent-version-stack">${versionMarkup}<span class="agent-update-needed is-disabled" title="${escapeHtml(eligibility.reason)}">需本地维护 · Agent ${escapeHtml(release.version)}</span></div>`;
    }
    const blocker = eligibility.reason.includes("不在线")
      ? "设备离线"
      : eligibility.reason.includes("手动安装") || eligibility.reason.includes("完整包")
        ? "需手动升级"
        : eligibility.reason.includes("agent_update.v1")
          ? (String(agent.os_family || "").toLowerCase().startsWith("win")
            ? "需修复本地更新能力"
            : "需安装完整包")
          : "暂不可更新";
    return '<div class="agent-version-stack">' + versionMarkup
      + '<span class="agent-update-needed is-disabled" title="' + escapeHtml(eligibility.reason)
      + '">需要更新至 ' + escapeHtml(release.version) + ' · ' + escapeHtml(blocker) + "</span></div>";
  }
  return '<div class="agent-version-stack">' + versionMarkup
    + '<button class="text-button agent-update-needed" type="button" data-agent-update-release="'
      + escapeHtml(release.id) + '" data-agent-update-agent="' + escapeHtml(agent.id)
      + '">需要更新至 ' + escapeHtml(release.version) + "</button></div>";
}

function gpuMiningHashrateSnapshot(agent, gpu) {
  const index = gpuMetricIndex(gpu);
  const status = miningStatusForAgent(agent);
  const active = (index != null || (gpuReportedVendor(gpu) === "amd" && Boolean(fullGpuPciAddress(gpu?.pci_bus_id))))
    && agent?.status === "online"
    && status
    && ["running", "active", "degraded", "running_zero_hashrate", "running_partial_hashrate"].includes(miningDisplayState(status, agent));
  const readings = [];
  if (!active) return { active: false, status, readings };

  const details = Array.isArray(status.hashrate_details)
    ? status.hashrate_details.filter((detail) => detail && typeof detail === "object")
    : [];
  let sequence = 0;
  for (const detail of details) {
    if (!miningHashrateDetailIsFresh(status, detail, agent)) continue;
    const role = String(detail.role || "");
    const process = ["primary", "secondary"].includes(role)
      && status?.[role]
      && typeof status[role] === "object"
      ? status[role]
      : null;
    const minerType = String(
      detail.miner_type
      || process?.miner_type
      || (role === "primary" ? status.miner_type : "")
      || "",
    ).trim().toLowerCase();
    const algorithm = String(detail.algorithm || "").trim().toLowerCase();
    if (["randomx", "rx", "rx/0", "rx0"].includes(algorithm)) continue;
    if (minerType === "imported" && (status.process_verified !== true || status.gpu_hashrate_status !== "reported"
        || !agent.capabilities?.includes("managed_mining.flight_scripts.v1"))) continue;
    const authority = ["srbminer", "pearlminer", "imported"].includes(minerType)
      ? 2
      : minerType ? 0 : 1;
    if (!authority) continue;
    const gpuHashrates = Array.isArray(detail.gpu_hashrates) ? detail.gpu_hashrates : [];
    for (const reading of gpuHashrates) {
      if (!reading || typeof reading !== "object") continue;
      const readingIndex = typeof reading.index === "string" && /^\d+$/.test(reading.index)
        ? Number(reading.index)
        : reading.index;
      if (readingIndex !== index || !miningHashrateDetailIsFresh(status, reading, agent)) continue;
      if (!hasHashrateAmount(reading.hashrate)) continue;
      const hashrate = Number(reading.hashrate);
      if (!Number.isFinite(hashrate) || hashrate < 0) continue;
      const observedAt = Date.parse(
        readingTimestamp(reading)
        || readingTimestamp(detail)
        || status.stats_updated_at
        || status.checked_at
        || "",
      );
      const identity = [detail.coin, detail.algorithm].filter(Boolean).join(" · ")
        || "GPU 算力";
      readings.push({
        identity,
        authority,
        rawRate: hashrate,
        rawUnit: reading.hashrate_unit || detail.hashrate_unit || status.hashrate_unit,
        observedAt: Number.isFinite(observedAt) ? observedAt : Number.NEGATIVE_INFINITY,
        sequence: sequence++,
        amount: formatHashrateAmount(
          hashrate,
          reading.hashrate_unit || detail.hashrate_unit || status.hashrate_unit,
        ),
      });
    }
  }
  return { active: true, status, readings };
}

function readingTimestamp(detail) {
  return [
    detail?.sampled_at,
    detail?.updated_at,
    detail?.stats_updated_at,
  ].find((value) => typeof value === "string" && value.trim()) || "";
}

function gpuMiningHashrateTileReading(agent, gpu) {
  return gpuMiningHashrateSnapshot(agent, gpu).readings.reduce((selected, reading) => {
    if (!selected) return reading;
    if (reading.authority !== selected.authority) {
      return reading.authority > selected.authority ? reading : selected;
    }
    if (reading.observedAt !== selected.observedAt) {
      return reading.observedAt > selected.observedAt ? reading : selected;
    }
    return reading.sequence > selected.sequence ? reading : selected;
  }, null);
}

function gpuTileHashrateAmountMarkup(amount) {
  const value = String(amount || "").trim();
  const parts = value.match(/^(.+?)\s+([kMGTPE]?H\/s)$/i);
  if (!parts) return escapeHtml(value);
  return `${escapeHtml(parts[1])}<span class="gpu-temperature-hashrate-unit">`
    + `${escapeHtml(parts[2])}</span>`;
}

function gpuDriverUnavailable(gpu) {
  return gpu?.driver_available === false
    && gpu?.error === "nvidia_driver_unavailable";
}

function gpuTileModelLabel(name, index) {
  const fullName = String(name || "").trim().replace(/\s+/g, " ");
  if (!fullName) return `GPU ${index ?? "—"}`;
  const model = fullName
    .replace(/^(?:NVIDIA(?: Corporation)?\s+)?(?:GeForce\s+|Tesla\s+|Quadro\s+)?/i, "")
    .replace(/^RTX\s+/i, "")
    .replace(/^(?:AMD|ATI)\s+Radeon\s+(?=RX\b)/i, "")
    .replace(/^AMD\s+/i, "")
    .replace(/^Intel(?:\(R\))?\s+(?:Corporation\s+)?/i, "")
    .replace(/\((?:R|TM)\)/gi, "")
    .replace(/\s+(?:Graphics|GPU|Series)$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return model || fullName;
}

function gpuUtilizationPlaceholderMarkup(reason) {
  return `<span class="gpu-utilization-placeholder" role="img" aria-label="${escapeHtml(reason)}" title="${escapeHtml(reason)}">—</span>`;
}

function gpuUtilizationTableMarkup(agent) {
  const reported = Array.isArray(agent.metrics?.gpus) ? agent.metrics.gpus : null;
  const gpus = reported ? reported.filter((gpu) => gpu && typeof gpu === "object") : [];
  if (!gpus.length) return gpuUtilizationPlaceholderMarkup(reported === null
    ? "GPU数据暂未上报" : reported.length ? "GPU上报数据暂不可用" : "设备当前未上报GPU");
  return '<div class="gpu-utilization-list">' + gpus.map((gpu) => {
    const index = gpuMetricIndex(gpu);
    const fullName = String(gpu.name || "").trim();
    const modelMarkup = `<small class="gpu-model-label" title="${escapeHtml(fullName || "型号未上报")}">`
      + `${escapeHtml(gpuTileModelLabel(fullName, index))}</small>`;
    if (gpuDriverUnavailable(gpu)) {
      const pciBus = String(gpu.pci_bus_id || "").trim() || "PCI 地址未上报";
      const tooltip = `${fullName || "NVIDIA GPU"} · ${pciBus} · NVIDIA 驱动未能绑定`;
      return '<div class="gpu-utilization-row" title="' + escapeHtml(tooltip)
        + '" aria-label="' + escapeHtml(tooltip)
        + '">' + modelMarkup + '<em class="gpu-temperature-badge is-error">驱动异常</em></div>';
    }
    const fanSpeedRaw = gpu.fan_percent ?? gpu.fan_speed_percent ?? gpu.fan_speed;
    const normalizedFanSpeed = typeof fanSpeedRaw === "string"
      ? fanSpeedRaw.trim().replace(/%$/, "")
      : fanSpeedRaw;
    const fanSpeed = Number(normalizedFanSpeed);
    const fanSpeedLabel = fanSpeedRaw !== null
      && fanSpeedRaw !== undefined
      && fanSpeedRaw !== ""
      && typeof fanSpeedRaw !== "boolean"
      && Number.isFinite(fanSpeed)
      ? `${Math.round(fanSpeed)}%`
      : "未上报";
    const temperature = Number(gpu.temperature_c);
    const hasTemperature = gpu.temperature_c !== null
      && gpu.temperature_c !== undefined
      && gpu.temperature_c !== ""
      && typeof gpu.temperature_c !== "boolean"
      && Number.isFinite(temperature);
    const temperatureLabel = hasTemperature ? `${Math.round(temperature)}°C` : "—";
    const temperatureState = !hasTemperature ? "is-missing" : temperature > 75 ? "is-hot" : "is-normal";
    const hashrate = gpuMiningHashrateTileReading(agent, gpu);
    const hashrateMarkup = hashrate
      ? `<span class="gpu-temperature-hashrates"><small class="gpu-temperature-hashrate" title="${escapeHtml(hashrate.identity)}">`
        + `${gpuTileHashrateAmountMarkup(hashrate.amount)}</small></span>`
      : "";
    const hashrateLabel = hashrate
      ? ` · 算力 ${hashrate.identity} ${hashrate.amount}`
      : "";
    const tooltip = `GPU ${index ?? "—"} · ${fullName || "型号未上报"} · 风扇 ${fanSpeedLabel}${hashrateLabel}`;
    return '<div class="gpu-utilization-row" title="' + escapeHtml(tooltip) + '" aria-label="'
      + escapeHtml(tooltip) + '">' + modelMarkup + '<em class="gpu-temperature-badge ' + temperatureState + '">'
      + temperatureLabel + `</em>${hashrateMarkup}</div>`;
  }).join("") + "</div>";
}

const configurationRefreshDismissKey = "rigpilot_configuration_refresh_dismissed_v1";

function configurationRefreshSignature(refresh) {
  return [
    refresh?.status,
    refresh?.updated_at,
    refresh?.completed_at,
    refresh?.command_id,
    refresh?.desired_fingerprint,
  ].map((value) => String(value || "")).join("|");
}

function dismissedConfigurationRefreshes() {
  try {
    const value = JSON.parse(localStorage.getItem(configurationRefreshDismissKey) || "{}");
    const stored = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    return { ...stored, ...state.configurationRefreshDismissals };
  } catch {
    return { ...state.configurationRefreshDismissals };
  }
}

function persistConfigurationRefreshDismissals(dismissed) {
  state.configurationRefreshDismissals = dismissed;
  try {
    localStorage.setItem(configurationRefreshDismissKey, JSON.stringify(dismissed));
  } catch {
    // Private browsing may reject durable storage; the in-memory preference
    // still hides the badge for the current signed-in session.
  }
}

function configurationRefreshIsDismissed(agent) {
  const refresh = agent?.configuration_refresh;
  if (String(refresh?.status || "").toLowerCase() !== "succeeded") return false;
  return dismissedConfigurationRefreshes()[agent.id] === configurationRefreshSignature(refresh);
}

function dismissConfigurationRefresh(agentId) {
  const agent = state.agents.find((item) => item.id === agentId);
  if (!agent || String(agent.configuration_refresh?.status || "").toLowerCase() !== "succeeded") return;
  const dismissed = dismissedConfigurationRefreshes();
  dismissed[agent.id] = configurationRefreshSignature(agent.configuration_refresh);
  persistConfigurationRefreshDismissals(dismissed);
  renderDevices();
  if (state.selectedAgent?.id === agent.id) renderDrawer(agent);
}

function dismissibleConfigurationRefreshAgents() {
  const dismissed = dismissedConfigurationRefreshes();
  return state.agents.filter((agent) => {
    const refresh = agent?.configuration_refresh;
    return String(refresh?.status || "").toLowerCase() === "succeeded"
      && dismissed[agent.id] !== configurationRefreshSignature(refresh);
  });
}

function syncConfigurationRefreshClearButton() {
  const button = $("#clearConfigurationRefreshBadgesButton");
  if (!button) return;
  const count = dismissibleConfigurationRefreshAgents().length + dismissibleAgentUpdates().length;
  button.disabled = count === 0;
  button.textContent = count ? `清除已完成提示 (${count})` : "清除已完成提示";
  button.setAttribute(
    "aria-label",
    count ? `清除全部 ${count} 条已完成提示` : "没有可清除的已完成提示",
  );
}

function dismissAllConfigurationRefreshes() {
  const agents = dismissibleConfigurationRefreshAgents();
  const updates = dismissibleAgentUpdates();
  if (!agents.length && !updates.length) {
    syncConfigurationRefreshClearButton();
    return;
  }
  const dismissed = dismissedConfigurationRefreshes();
  for (const agent of agents) {
    dismissed[agent.id] = configurationRefreshSignature(agent.configuration_refresh);
  }
  if (agents.length) persistConfigurationRefreshDismissals(dismissed);
  if (updates.length) {
    const updateDismissals = dismissedAgentUpdates();
    for (const { agent, update } of updates) {
      updateDismissals[agent.id] = agentUpdateDismissalSignature(update);
    }
    persistAgentUpdateDismissals(updateDismissals);
  }
  renderDevices();
  if (state.selectedAgent) renderDrawer(state.selectedAgent);
  toast(`已清除 ${agents.length + updates.length} 条已完成提示`);
}

function bindConfigurationRefreshDismiss(root = document) {
  $$('[data-dismiss-configuration-refresh]', root).forEach((button) => button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    dismissConfigurationRefresh(button.dataset.dismissConfigurationRefresh);
  }));
}

function configurationRefreshBadge(agent, detailed = false) {
  const refresh = agent?.configuration_refresh;
  if (!refresh || typeof refresh !== "object") return "";
  const status = String(refresh.status || "").toLowerCase();
  if (status === "succeeded" && configurationRefreshIsDismissed(agent)) return "";
  const display = {
    pending: ["配置待更新", "pending"],
    preparing: ["配置下发中", "progress"],
    queued: ["配置下发中", "progress"],
    dispatched: ["配置下发中", "progress"],
    running: ["配置下发中", "progress"],
    succeeded: ["配置已更新", "success"],
    failed: ["配置更新失败", "failed"],
    cancelled: ["配置更新失败", "failed"],
    expired: ["配置更新失败", "failed"],
  }[status];
  if (!display) return "";
  const pendingHint = String(refresh.trigger_id || "").startsWith("desired:")
    ? "等待设备确认后下发已选择的飞行表"
    : agent.status === "offline" ? "设备上线并开始挖矿后自动下发最新配置"
    : "等待设备进入挖矿状态后下发最新配置";
  const hint = status === "pending"
    ? pendingHint
    : status === "succeeded" ? "设备已应用最新钱包和飞行表配置"
      : refresh.last_error || display[0];
  const dismiss = status === "succeeded"
    ? `<button type="button" data-dismiss-configuration-refresh="${escapeHtml(agent.id)}" aria-label="关闭配置已更新提示" title="关闭提示">×</button>`
    : "";
  return `<span class="configuration-refresh-badge ${display[1]}${detailed ? " detailed" : ""}" title="${escapeHtml(hint)}"><span>${escapeHtml(display[0])}</span>${dismiss}</span>`;
}


function deviceStatusCellMarkup(agent, showConfigurationRefresh = false) {
  const lastSeen = formatTime(agent.last_seen);
  const absolute = formatTime(agent.last_seen, false);
  return `<div class="device-status-stack"><span class="fleet-contact"><span class="status-pill ${escapeHtml(agent.status)}">${escapeHtml(statusLabel(agent.status))}</span><small class="device-last-seen" title="最后在线：${escapeHtml(absolute)}" aria-label="最后在线：${escapeHtml(absolute)}">${escapeHtml(lastSeen)}</small></span>${agentUpdateStatusMarkup(agent)}${showConfigurationRefresh ? configurationRefreshBadge(agent) : ""}</div>`;
}

// Mobile summaries use the same snapshot as the full table. Never present a subtotal as total power.
let expandedFleetId = null;
function fleetCardMetrics(agent, snapshot) {
  const fresh = overviewFreshOnlineAgent(agent);
  const reported = fresh && Array.isArray(agent.metrics?.gpus) ? agent.metrics.gpus : null;
  const cpuOnly = reported?.length === 0;
  const cpu = cpuOnly ? cpuTemperatureC(agent.metrics) : null;
  const driverFault = reported?.some(gpu => gpu?.driver_available === false);
  const cleanReading = value => (typeof value === "number" || (typeof value === "string" && value.trim())) ? value : null;
  const gpus = reported?.map(gpu => {
    if (!gpu || typeof gpu !== "object") return null;
    const available = gpu.driver_available !== false;
    return {uuid:gpuMetricUuid(gpu), index:gpuMetricIndex(gpu), pci_bus_id:gpu.pci_bus_id,
      power_w:available ? cleanReading(gpu.power_w) : null,
      temperature_c:available ? cleanReading(gpu.temperature_c) : null};
  }) || [];
  const info = overviewGpuTelemetry({status:agent.status, last_seen:agent.last_seen, metrics:{gpus}});
  const complete = info.total > 0 && !gpus.includes(null) && !driverFault;
  const power = complete && info.powerCount === info.total ? overviewFormatPower(info.powerW) : "—";
  const peak = cpuOnly ? cpu : complete && info.temperatures.length === info.total ? Math.max(...info.temperatures) : null;
  const degrees = Number.isFinite(peak) ? Math.round(peak) + " °C" : "—";
  const field = (label, amount, kind) => {
    const [value, ...unit] = String(amount).split(" ");
    return `<div class="fleet-reading ${kind}${amount === "—" ? " is-empty" : ""}"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}${unit.length ? ` <small>${escapeHtml(unit.join(" "))}</small>` : ""}</strong></div>`;
  };
  const rates = fresh && snapshot.rows.length
    ? snapshot.rows.map(row => field([row.coin, snapshot.rows.length > 1 ? row.roleLabel : "", "算力"].filter(Boolean).join(" "), row.amount === "--" ? "—" : row.amount, "is-rate")).join("")
    : field("算力", "—", "is-rate");
  const warning = driverFault ? "GPU 驱动异常" : agent.status === "online" && !fresh ? "心跳过期" : "";
  const powerCell = cpuOnly ? "" : field("GPU 功耗", power, "is-power");
  return `<div class="fleet-card-metrics${cpuOnly ? " cpu-only" : ""}">
    <div class="fleet-rates">${rates}</div>${powerCell}
    ${field(cpuOnly ? "CPU 温度" : "GPU 最高温", degrees, Number.isFinite(peak) ? (peak >= 75 ? "is-hot" : "is-normal") : "")}
    ${warning ? `<div class="fleet-card-warning">${warning}</div>` : ""}
  </div>`;
}

function fleetNodeMarkup(agent) {
  const address = typeof agent.controller_node === "string" ? agent.controller_node.trim() : "";
  const masked = Boolean(address) && !state.fleetNodesVisible;
  // The mask uses a neutral pattern. Never put a concealed address in the DOM.
  const value = !address ? "待上报" : masked ? "" : escapeHtml(address);
  const hint = !address ? "等待心跳上报" : agent.status === "online" ? "当前上报的地址" : "上次上报的地址";
  return `<div class="fleet-node${!address ? " is-unknown" : masked ? " is-masked" : ""}" title="${hint}">
    <span class="fleet-node-value"${masked ? ' aria-label="地址已隐藏"' : ""}>${value}</span>
  </div>`;
}

function deviceTableRow(agent) {
  const os = osLabel(agent);
  const metrics = agent.metrics || {};
  const resourcesOnline = agent.status === "online";
  const miningSnapshot = deviceTableMiningSnapshot(agent);
  const flightName = escapeHtml(deviceFlightSheetName(miningStatusForAgent(agent)));
  const cardFlight = flightName ? `<span class="fleet-card-flight">${flightName}</span>` : "";
  const flightLabel = flightName ? `<span class="device-mining-flight" title="${flightName}">${flightName}</span>` : "";
  const usage = (value, detail = "") => `<div class="usage"><strong${detail ? ' class="usage-summary"' : ""}>${metric(value)}${detail ? `<em title="${escapeHtml(detail)}">· ${escapeHtml(detail)}</em>` : ""}</strong><div class="usage-line"><i style="width:${clampPercent(value)}%"></i></div></div>`;
  const cpuCell = resourcesOnline ? usage(metrics.cpu_percent, cpuTemperatureLabel(metrics)) : "-";
  const memoryCell = resourcesOnline ? usage(metrics.memory_percent) : "-";
  const gpuCell = resourcesOnline ? gpuUtilizationTableMarkup(agent)
    : gpuUtilizationPlaceholderMarkup("设备离线，GPU状态未确认");
  return `<tr data-agent-id="${escapeHtml(agent.id)}">
    <td class="fleet-col-device"><div class="device-ident"><span class="os-badge ${os.className}">${os.short}</span><div><strong>${escapeHtml(agent.name)}</strong>${cardFlight}</div></div></td>
    <td class="fleet-col-status">${deviceStatusCellMarkup(agent, true)}</td>
    <td class="fleet-col-coin">${deviceMiningColumnMarkup(miningSnapshot, "coin")}</td>
    <td class="fleet-col-miner">${flightLabel}${deviceMiningColumnMarkup(miningSnapshot, "miner")}</td>
    <td class="fleet-col-hashrate">${deviceMiningColumnMarkup(miningSnapshot, "hashrate")}</td>
    <td class="fleet-col-cpu">${cpuCell}</td><td class="fleet-col-memory">${memoryCell}</td><td class="fleet-col-gpu">${gpuCell}${fleetCardMetrics(agent, miningSnapshot)}
      <button type="button" class="fleet-card-more" aria-expanded="${String(expandedFleetId === String(agent.id))}" aria-label="${escapeHtml(agent.name)} 的更多操作"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="4" cy="10" r="1.6"/><circle cx="10" cy="10" r="1.6"/><circle cx="16" cy="10" r="1.6"/></svg></button></td>
    <td class="fleet-col-agent">${agentVersionCellMarkup(agent)}${fleetNodeMarkup(agent)}</td><td class="fleet-col-actions"><div class="table-row-actions">${miningControlButtons(agent)}${state.user?.role === "admin" && agent.status === "offline" ? `<button class="text-button danger-text" type="button" data-delete-agent="${escapeHtml(agent.id)}" data-agent-name="${escapeHtml(agent.name)}">删除</button>` : ""}<span class="row-arrow">›</span></div></td>
  </tr>`;
}

function setTableVisible(table, visible) {
  if (!table) return;
  table.classList.toggle("hidden", !visible);
  table.closest(".table-wrap")?.classList.toggle("hidden", !visible);
  // The narrow layout stacks fields in the same row, using the actual column labels.
  if (visible && table.tHead && table.matches(".resource-table:not(.flight-table)")) {
    const headers = Array.from(table.tHead.rows[0].cells, cell => cell.textContent.trim());
    for (const row of table.tBodies[0].rows) {
      for (const cell of row.cells) {
        const label = headers[cell.cellIndex];
        if (label && cell.cellIndex > 1) cell.dataset.column = label;
      }
    }
  }
}

function overviewFreshOnlineAgent(agent) {
  const heartbeatAt = Date.parse(agent?.last_seen);
  return agent?.status === "online" && Number.isFinite(heartbeatAt)
    && Math.abs(Date.now() - heartbeatAt) <= 120000;
}

function overviewGpuTelemetry(agent) {
  const result = { total: 0, powerCount: 0, powerW: 0, temperatures: [], fans: [] };
  if (!overviewFreshOnlineAgent(agent)) return result;
  const gpus = Array.isArray(agent?.metrics?.gpus) ? agent.metrics.gpus : [];
  const seen = new Set();
  for (const [position, gpu] of gpus.entries()) {
    if (!gpu || typeof gpu !== "object") continue;
    const identity = gpuMetricUuid(gpu) || fullGpuPciAddress(gpu.pci_bus_id)
      || `index:${gpuMetricIndex(gpu) ?? position}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    result.total += 1;
    const rawPower = gpu.power_w;
    const powerW = Number(rawPower);
    if (rawPower !== null && rawPower !== undefined && rawPower !== ""
        && typeof rawPower !== "boolean" && Number.isFinite(powerW) && powerW >= 0) {
      result.powerW += powerW;
      result.powerCount += 1;
    }
    const temperature = Number(gpu.temperature_c);
    if (gpu.temperature_c !== null && gpu.temperature_c !== undefined && gpu.temperature_c !== ""
        && Number.isFinite(temperature) && temperature >= -20 && temperature <= 150) {
      result.temperatures.push(temperature);
    }
    const fan = Number(gpu.fan_speed_percent);
    if (gpu.fan_speed_percent !== null && gpu.fan_speed_percent !== undefined && gpu.fan_speed_percent !== ""
        && Number.isFinite(fan) && fan >= 0 && fan <= 100) {
      result.fans.push(fan);
    }
  }
  return result;
}

function overviewFormatPower(watts) {
  if (!Number.isFinite(watts) || watts < 0) return "—";
  if (watts >= 1000) return `${(watts / 1000).toFixed(2)} kW`;
  return `${Math.round(watts)} W`;
}

function overviewHashrateGroups(agents = state.agents) {
  const groups = new Map();
  let missingOnline = 0;
  for (const agent of agents) {
    if (!overviewFreshOnlineAgent(agent)) continue;
    const rows = deviceTableMiningSnapshot(agent).rows;
    const seen = new Set();
    let reported = false;
    for (const row of rows) {
      const hps = row.hashrateHps;
      const coin = String(row.coin || "").trim().toUpperCase();
      const algorithm = String(row.algorithm || "").trim().toLowerCase();
      const role = String(row.sourceRole || "").trim().toLowerCase();
      if (!Number.isFinite(hps) || hps < 0 || !coin || coin === "—" || coin === "UNKNOWN") continue;
      if (rows.length > 1 && ["total", "aggregate", "all"].includes(role)) continue;
      const readingKey = `${role}\u0000${coin}\u0000${algorithm}`;
      if (seen.has(readingKey)) continue;
      seen.add(readingKey);
      const group = groups.get(coin) || { coin, algorithms: new Set(), hps: 0, agentIds: new Set() };
      group.hps += hps;
      if (algorithm) group.algorithms.add(algorithm);
      group.agentIds.add(agent.id);
      groups.set(coin, group);
      reported = true;
    }
    if (!reported) missingOnline += 1;
  }
  return {
    groups: [...groups.values()].sort((left, right) => left.coin.localeCompare(right.coin)),
    missingOnline,
  };
}

function renderOverviewAggregateSummary() {
  const { groups, missingOnline } = overviewHashrateGroups();
  const breakdown = $("#summaryHashrateGroups");
  if (groups.length) {
    const rendered = groups.map((group) => {
      const algorithms = [...group.algorithms].sort().join(" / ");
      const detail = [
        group.coin,
        formatHashrateAmount(group.hps, "H/s"),
        algorithms ? `算法 ${algorithms}` : "",
        `${group.agentIds.size} 台在线设备`,
        missingOnline ? `${missingOnline} 台在线设备无可用统计` : "",
      ].filter(Boolean).join(" · ");
      return `<span role="listitem" title="${escapeHtml(detail)}"><b>${escapeHtml(group.coin)}</b><strong>${escapeHtml(formatHashrateAmount(group.hps, "H/s"))}</strong></span>`;
    }).join("");
    if (rendered !== breakdown.renderedMarkup) {
      breakdown.innerHTML = rendered;
      breakdown.renderedMarkup = rendered;
    }
  } else {
    breakdown.renderedMarkup = null;
    const reason = state.agents.some(overviewFreshOnlineAgent)
      ? "在线设备尚无可用的新鲜币种算力" : "暂无在线设备或新鲜算力统计";
    breakdown.innerHTML = `<span class="summary-hashrate-empty" role="listitem" title="${escapeHtml(reason)}">—</span>`;
  }
  const telemetry = state.agents.map(overviewGpuTelemetry);
  const known = telemetry.reduce((total, item) => total + item.powerCount, 0);
  const total = telemetry.reduce((sum, item) => sum + item.total, 0);
  const watts = telemetry.reduce((sum, item) => sum + item.powerW, 0);
  const power = known ? overviewFormatPower(watts) : "—";
  if ($("#summaryGpuPower").textContent !== power) $("#summaryGpuPower").textContent = power;
  $("#summaryGpuPowerNote").textContent = known
    ? `${known} 张在线 GPU 已上报${total > known ? `，${total - known} 张缺失` : ""}；不含 CPU/主机`
    : "暂无在线 GPU 功耗上报；不含 CPU/主机";
}

// Keep the row and unchanged cells in the document. A heartbeat often changes
// only the timestamp and measurements. Never rebind buttons in retained cells.
const renderedFleetRows = new WeakMap();

// Telemetry is display-only. Reuse the actual text nodes, bars and tiles, so
// a single temperature tick doesn't replace every GPU or the card menu.
function patchFleetReading(current, fresh) {
  if (current.isEqualNode(fresh)) return;
  if (current.nodeName !== fresh.nodeName || current.childNodes.length !== fresh.childNodes.length) {
    current.replaceWith(fresh);
    return;
  }
  if (current.nodeType !== Node.ELEMENT_NODE) {
    current.data = fresh.data;
    return;
  }
  for (const key of current.getAttributeNames()) {
    if (!fresh.hasAttribute(key)) current.removeAttribute(key);
  }
  for (const attr of fresh.attributes) {
    if (current.getAttribute(attr.name) !== attr.value) current.setAttribute(attr.name, attr.value);
  }
  const updates = Array.from(fresh.childNodes);
  updates.forEach((child, index) => patchFleetReading(current.childNodes[index], child));
}

function reconcileFleetRows(body, agents, html) {
  const previous = new Map(Array.from(body.rows, row => [row.dataset.agentId, row]));
  const scratch = document.createElement("tbody");
  const active = document.activeElement;
  let restore = null;
  for (let i = 0; i < agents.length; i++) {
    const id = String(agents[i].id);
    let row = previous.get(id);
    previous.delete(id);
    if (!row || renderedFleetRows.get(row) !== html[i]) {
      scratch.innerHTML = html[i];
      const next = scratch.rows[0];
      if (!row) {
        row = next;
        bindAgentRows([row]);
        bindFleetActions(row);
      } else {
        const focusedCell = active?.closest("td");
        const cells = Array.from(next.cells);
        for (const [index, cell] of cells.entries()) {
          const old = row.cells[index];
          if (old.isEqualNode(cell)) continue;
          if (old.matches(".fleet-col-cpu, .fleet-col-memory, .fleet-col-hashrate, .fleet-col-gpu")
              && old.childNodes.length === cell.childNodes.length) {
            patchFleetReading(old, cell);
            continue;
          }
          if (old === focusedCell) {
            const buttons = $$("button", cell);
            const preserved = buttons.find(button => button.isEqualNode(active));
            restore = preserved || row;
          }
          old.replaceWith(cell);
          bindFleetActions(cell);
        }
        const name = "打开设备 " + (row.querySelector("strong")?.textContent || "详情");
        if (row.getAttribute("aria-label") !== name) row.setAttribute("aria-label", name);
      }
      renderedFleetRows.set(row, html[i]);
    }
    if (body.rows[i] !== row) {
      if (!restore && row.contains(active)) restore = active;
      body.insertBefore(row, body.rows[i] || null);
    }
  }
  for (const row of previous.values()) row.remove();
  if (restore?.isConnected && !restore.disabled && document.activeElement !== restore) {
    restore.focus({preventScroll:true});
  }
}

function bindFleetActions(root) {
  $$('[data-delete-agent]', root).forEach((button) => button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    deleteOfflineAgent(button.dataset.deleteAgent, button.dataset.agentName);
  }));
  $$('[data-mining-action]', root).forEach((button) => button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    controlMining(button.dataset.miningAction, button.dataset.agentId, button.dataset.agentName, button);
  }));

  $$('[data-agent-update-release]', root).forEach((button) => button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    openAgentUpdateDialog(button.dataset.agentUpdateRelease, button.dataset.agentUpdateAgent);
  }));
  bindConfigurationRefreshDismiss(root);
  bindAgentUpdateDismiss(root);
}

function renderDevices() {
  const agents = filteredAgents();
  const eye = $("#fleetNodeVisibility");
  const action = state.fleetNodesVisible ? "隐藏" : "显示";
  eye.setAttribute("aria-pressed", String(state.fleetNodesVisible));
  eye.setAttribute("aria-label", action + "全部节点地址");
  eye.title = action + "全部地址";
  $$(".filter-tab[data-filter]").forEach((button) => {
    const selected = button.dataset.filter === state.filter;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  const body = $("#deviceTableBody");
  const html = agents.map(deviceTableRow);
  if (body.rows?.length && agents.length) {
    reconcileFleetRows(body, agents, html);
  } else {
    body.innerHTML = html.join("");
    const rows = $$("tr[data-agent-id]", body);
    if (rows.length) {
      rows.forEach((row, index) => renderedFleetRows.set(row, html[index]));
      bindAgentRows(rows);
      bindFleetActions(body);
    }
  }
  const empty = $("#deviceEmpty");
  empty.classList.toggle("hidden", agents.length > 0);
  if (!agents.length) {
    const filtered = Boolean(state.agents.length);
    const description = filtered ? "尝试其他名称、地址或挖矿状态。"
      : state.user?.role === "admin" ? "从「接入设备」开始，完成注册后会在这里显示。" : "设备完成注册后会出现在这里。";
    const title = filtered ? "没有匹配的设备" : "还没有设备";
    if ($("h3", empty).textContent !== title) $("h3", empty).textContent = title;
    if ($("p", empty).textContent !== description) $("p", empty).textContent = description;
    $("#resetFleetFilters").classList.toggle("hidden", !filtered);
  }
  setTableVisible(body.closest("table"), agents.length > 0);
  syncConfigurationRefreshClearButton();
}

async function controlRemoteCommand(commandId, operation, commandName, button) {
  if (!commandId || !["cancel", "abandon"].includes(operation)) return;
  const displayName = commandName || "远程任务";
  const runtimeCancel = operation === "cancel"
    && ["dispatched", "running"].includes(button.dataset.commandState || "");
  const question = operation === "cancel"
    ? runtimeCancel
      ? `确认取消执行中的“${displayName}”任务？\n\n取消将停止服务端任务并释放操作通道；若设备端已卡死（如 GPU 驱动无响应），可能仍需重启设备恢复。`
      : `确认取消尚未被设备领取的“${displayName}”任务？`
    : `确认结束“${displayName}”的离线遗留记录？\n\n这只会结束控制端记录，无法保证设备上已经开始的动作被中断。`;
  if (!window.confirm(question)) return;
  button.disabled = true;
  try {
    const suffix = operation === "cancel" ? "cancel" : "abandon";
    await api(`/api/commands/${encodeURIComponent(commandId)}/${suffix}`, { method: "POST" });
    toast(operation === "cancel"
      ? (runtimeCancel ? "执行中任务已取消（服务端）；设备端如仍卡死请重启设备" : "等待任务已取消")
      : "离线遗留任务记录已结束");
    if (state.selectedAgent?.id) await loadDeviceActivity(state.selectedAgent.id, { force: true });
    await refreshAll(true);
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

async function clearAgentUpdateHistory() {
  if (state.user?.role !== "admin") return;
  if (!window.confirm("确认清理全部已完成的被控端更新记录？此操作不受状态筛选影响。\n\n进行中的更新不会被删除；历史记录清理后无法恢复。")) return;
  const button = $("#clearAgentUpdateHistoryButton");
  button.disabled = true;
  try {
    const result = await api("/api/agent-updates/history", { method: "DELETE" });
    const count = result?.update_jobs_deleted;
    toast(Number.isSafeInteger(count) ? (count ? `已清理 ${count} 条被控端更新记录` : "没有可清理的更新记录") : "被控端更新历史已清理");
    await refreshAll(true);
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

function validSetupState(value) {
  return value && ["pending", "deferred", "complete"].includes(value.status)
    && ["password", "device", "configuration", "done"].includes(value.step)
    && typeof value.password_changed === "boolean" && Number.isSafeInteger(value.revision) && value.revision >= 0;
}

function renderSetupWizard() {
  const data = state.setupState;
  const busy = state.setupLoading || state.setupSaving;
  const step = ["password", "device", "configuration"].includes(data?.step) ? data.step
    : data?.password_changed === true ? "device" : "password";
  const statuses = { pending: "安装向导尚未完成", deferred: "已选择稍后继续", complete: "安装向导已完成" };
  $("#setupStatus").textContent = state.setupError || (state.setupLoading ? "正在读取安装向导进度…" : statuses[data?.status] || "可打开向导查看安装步骤");
  $("#setupError").textContent = state.setupError;
  $("#setupControllerAddress").textContent = String(window.location?.origin || "当前地址暂不可用");
  $("#setupPasswordState").textContent = data?.password_changed === true
    ? "已在安装向导中完成密码修改。" : "建议先更改管理员密码，使用自己保管的密码登录控制端。";
  $("#setupPasswordProgress").textContent = data?.password_changed === true ? "已修改" : "未修改";
  $$("[data-setup-panel]").forEach((panel) => panel.classList.toggle("hidden", panel.dataset.setupPanel !== step));
  $$("[data-setup-step]").forEach((button) => {
    button.classList.toggle("is-current", button.dataset.setupStep === step);
    button.setAttribute("aria-current", button.dataset.setupStep === step ? "step" : "false");
  });
  $$("button", $("#setupDialog")).forEach((button) => { button.disabled = Boolean(busy); });
  $("#openSetupButton").disabled = Boolean(busy);
  $("#setupPreviousButton").disabled = Boolean(busy || step === "password");
  $("#setupNextButton").textContent = step === "configuration" ? "完成向导"
    : step === "password" && data?.password_changed !== true ? "暂时跳过" : "下一步";
  $("#setupNextButton").classList.toggle("btn-primary", step !== "password" || data?.password_changed === true);
  $("#setupNextButton").classList.toggle("btn-secondary", step === "password" && data?.password_changed !== true);
  $("#setupDialog").setAttribute("aria-busy", String(Boolean(busy)));
}

async function loadSetupState({ autoOpen = false } = {}) {
  if (state.user?.role !== "admin" || !state.token) return false;
  const requestId = ++state.setupRequestId;
  const authEpoch = state.authEpoch, token = state.token;
  const stillCurrent = () => requestId === state.setupRequestId && authEpoch === state.authEpoch
    && token === state.token && state.user?.role === "admin";
  state.setupLoading = true;
  state.setupError = "";
  renderSetupWizard();
  try {
    const result = await api("/api/setup");
    if (!stillCurrent()) return false;
    if (!validSetupState(result)) throw new Error("Setup response not confirmed");
    state.setupState = result;
    renderSetupWizard();
    if (autoOpen && result.status === "pending" && !$("#setupDialog").open) $("#setupDialog").showModal();
    return true;
  } catch {
    if (!stillCurrent()) return false;
    state.setupError = "安装向导暂时无法读取，请稍后在系统设置重试。";
    return false;
  } finally {
    if (stillCurrent()) { state.setupLoading = false; renderSetupWizard(); }
  }
}

async function updateSetupState(action, step = "") {
  if (state.user?.role !== "admin" || !state.token || state.setupLoading || state.setupSaving || !validSetupState(state.setupState)) return false;
  const requestId = ++state.setupRequestId;
  const authEpoch = state.authEpoch, token = state.token;
  const stillCurrent = () => requestId === state.setupRequestId && authEpoch === state.authEpoch
    && token === state.token && state.user?.role === "admin";
  const body = { expected_revision: state.setupState.revision, action, ...(action === "step" ? { step } : {}) };
  state.setupSaving = true;
  state.setupError = "";
  renderSetupWizard();
  try {
    const result = await api("/api/setup", { method: "PATCH", body });
    if (!stillCurrent()) return false;
    if (!validSetupState(result)) throw new Error("Setup response not confirmed");
    state.setupState = result;
    renderSetupWizard();
    if (result.status !== "pending") $("#setupDialog").close();
    else if (action === "reopen" && !$("#setupDialog").open) $("#setupDialog").showModal();
    return true;
  } catch (requestError) {
    if (!stillCurrent()) return false;
    if (requestError.status === 409) {
      state.setupSaving = false;
      const loaded = await loadSetupState();
      if (loaded && authEpoch === state.authEpoch && token === state.token) {
        state.setupError = "向导进度已在其他会话更新，已读取最新进度，请重试。";
        renderSetupWizard();
      }
      return false;
    }
    state.setupError = requestError.status === 403 ? "当前账号没有管理安装向导的权限。" : "向导进度暂时无法保存，请重试。";
    return false;
  } finally {
    if (stillCurrent()) { state.setupSaving = false; renderSetupWizard(); }
  }
}

async function openSetupWizard() {
  if (state.setupLoading || state.setupSaving || !await loadSetupState()) return;
  await updateSetupState("reopen");
}

function openSetupPage(page) {
  if (state.user?.role !== "admin" || state.setupLoading || state.setupSaving || !["wallets", "pools", "flights"].includes(page)) return;
  $("#setupDialog").close();
  showPage(page);
}

function setPasswordChangeBusy(busy) {
  $$("input, button", $("#passwordChangeForm")).forEach((element) => { element.disabled = Boolean(busy); });
  $("#passwordChangeForm").setAttribute("aria-busy", String(Boolean(busy)));
  $("#submitPasswordChangeButton").textContent = busy ? "正在修改…" : "修改密码";
}

function clearPasswordChangeForm() {
  state.passwordChangeRequest = null;
  for (const selector of ["#passwordChangeCurrent", "#passwordChangeNew", "#passwordChangeConfirm"]) $(selector).value = "";
  $("#passwordChangeError").textContent = "";
  setPasswordChangeBusy(false);
}

function openPasswordChange() {
  if (state.user?.role !== "admin" || !state.token) return;
  clearPasswordChangeForm();
  $("#passwordChangeDialog").showModal();
  $("#passwordChangeCurrent").focus();
}

async function changeOwnPassword(event) {
  event.preventDefault();
  const dialog = $("#passwordChangeDialog");
  if (state.user?.role !== "admin" || !state.token || !dialog.open || state.passwordChangeRequest) return;
  const error = $("#passwordChangeError");
  error.textContent = "";
  const currentPassword = $("#passwordChangeCurrent").value;
  const newPassword = $("#passwordChangeNew").value;
  const confirmPassword = $("#passwordChangeConfirm").value;
  const length = (value) => Array.from(value).length;
  if (length(currentPassword) < 1 || length(currentPassword) > 256) {
    error.textContent = "请填写当前密码，最多 256 字符。";
    return;
  }
  if (length(newPassword) < 12 || length(newPassword) > 256) {
    error.textContent = "新密码须为 12–256 字符。";
    return;
  }
  if (confirmPassword !== newPassword) {
    error.textContent = "两次新密码不一致，请重新确认。";
    return;
  }
  const request = { authEpoch: state.authEpoch, token: state.token };
  const stillCurrent = () => state.passwordChangeRequest === request && state.authEpoch === request.authEpoch
    && state.token === request.token && dialog.open;
  state.passwordChangeRequest = request;
  setPasswordChangeBusy(true);
  try {
    const result = await api("/api/auth/password", { method: "POST", body: {
      current_password: currentPassword, new_password: newPassword, confirm_password: confirmPassword,
    } });
    if (!stillCurrent()) return;
    if (result?.changed !== true || result?.reauthenticate !== true) throw new Error("Password change response not confirmed");
    logout(false, "changed");
  } catch (requestError) {
    if (!stillCurrent()) return;
    const messages = {
      400: "当前密码不正确，请修改后重试。",
      403: "当前账号没有修改密码的权限。",
      422: "请检查密码长度和两次新密码是否一致。",
      429: "尝试过于频繁，请稍后重试。",
    };
    error.textContent = Object.hasOwn(messages, requestError.status) ? messages[requestError.status]
      : "暂时无法确认修改结果，请重新登录核对。";
  } finally {
    if (stillCurrent()) {
      state.passwordChangeRequest = null;
      setPasswordChangeBusy(false);
    }
  }
}

function renderUsers() {
  const container = $("#userList");
  if (!container) return;
  container.innerHTML = "";
  if (state.user?.role !== "admin") return;
  const visibleUsers = state.users.filter((user) => user?.is_active !== false);
  container.innerHTML = visibleUsers.map((user) => {
    const isCurrent = user.username === state.user.username;
    const role = ["admin", "operator", "viewer"].includes(user.role) ? user.role : "";
    return `<div class="user-row" data-role="${role}">
      <span class="avatar">${escapeHtml(user.username.slice(0, 1).toUpperCase())}</span>
      <div><strong>${escapeHtml(user.username)}${isCurrent ? '<span class="current-account">当前账号</span>' : ""}</strong><small>可登录 · ${formatTime(user.created_at, false)}</small></div>
      <div class="user-row-actions"><span class="command-status">${escapeHtml(roleLabel(user.role))}</span>${!isCurrent ? `<button class="text-button danger-text" type="button" data-delete-user="${escapeHtml(user.id)}" data-user-name="${escapeHtml(user.username)}">删除</button>` : ""}</div>
    </div>`;
  }).join("");
  $$('[data-delete-user]', container).forEach((button) => button.addEventListener("click", () => deleteUser(button.dataset.deleteUser, button.dataset.userName)));
}

async function deleteUser(userId, username) {
  if (state.user?.role !== "admin" || !userId) return;
  if (!window.confirm(`确认删除控制台用户“${username}”？该账号将立即无法登录。`)) return;
  try {
    await api(`/api/users/${encodeURIComponent(userId)}`, { method: "DELETE" });
    toast(`用户“${username}”已删除`);
    await refreshAll(true);
  } catch (error) {
    toast(error.message, "error");
  }
}

async function deleteOfflineAgent(agentId, agentName) {
  if (state.user?.role !== "admin" || !agentId) return;
  const displayName = agentName || "未命名设备";
  if (!window.confirm(`确认永久删除离线设备“${displayName}”？\n\n该设备的遥测与历史任务记录也会删除，且无法恢复。若仍有已送达或执行中的任务，将只结束控制端遗留记录；无法保证设备端动作尚未执行。`)) return;
  try {
    await api(`/api/agents/${encodeURIComponent(agentId)}?abandon_unfinished=true`, { method: "DELETE" });
    if (state.selectedAgent?.id === agentId) closeDrawer();
    toast(`离线设备“${displayName}”已删除`);
    await refreshAll(true);
  } catch (error) {
    toast(error.message, "error");
  }
}

async function controlMining(action, agentId, agentName, button) {
  if (!(state.user?.role === "operator" || state.user?.role === "admin")) return;
  if (!["stop_mining", "restart_mining"].includes(action) || !agentId) return;
  const agent = state.agents.find((item) => item.id === agentId);
  if (!agent || agent.status !== "online") { toast("设备离线，无法控制矿工", "error"); return; }
  if (pendingMiningControlReason(agent)) { toast(pendingMiningControlReason(agent), "error"); return; }
  if (action === "restart_mining") {
    const reason = scriptRestartIssue(agent, miningStatusForAgent(agent));
    if (reason) { toast(reason, "error"); return; }
  }
  const displayName = agentName || "未命名设备";
  const question = action === "stop_mining"
    ? `确认停止设备“${displayName}”当前的挖矿进程？\n\n停止矿工后会尝试把设备上的 NVML OC 恢复为硬件默认值；控制端保存的 OC 配置不会删除。恢复失败时任务会明确标记失败。`
    : `确认重启设备“${displayName}”当前的挖矿进程？\n\n挖矿会短暂中断。`;
  if (!window.confirm(question)) return;
  const ticket = { epoch: state.authEpoch };
  state.miningRequests.set(agentId, ticket);
  renderDevices();
  refreshSelectedAgentDrawer(true);
  try {
    await api(`/api/agents/${encodeURIComponent(agentId)}/commands`, {
      method: "POST",
      body: { action, payload: {} },
    });
    if (ticket.epoch !== state.authEpoch) return;
    toast(`${displayName} · ${actionNames[action]}任务已进入队列`);
    await refreshAll(true);
  } catch (error) {
    if (ticket.epoch === state.authEpoch) toast(`${displayName} · ${error.message}`, "error");
  } finally {
    if (state.miningRequests.get(agentId) === ticket) {
      state.miningRequests.delete(agentId);
      renderDevices();
      refreshSelectedAgentDrawer(true);
      if ($("#miningControlBatchDialog").open) syncMiningControlBatchSelection();
    }
  }
}

function renderWallets() {
  const body = $("#walletTableBody");
  if (!body) return;
  const isAdmin = state.user?.role === "admin";
  const canEdit = state.user?.role === "operator" || isAdmin;
  body.innerHTML = state.wallets.map((wallet) => `<tr>
    <td><strong>${escapeHtml(wallet.name)}</strong><small class="table-subline">${formatTime(wallet.created_at, false)}</small></td>
    <td><span class="tag">${escapeHtml(wallet.coin)}</span></td>
    <td><code class="address-cell" title="${escapeHtml(wallet.address)}">${escapeHtml(wallet.address)}</code></td>
    <td>${escapeHtml(wallet.note || "—")}</td>
    <td>${escapeHtml(wallet.created_by)}</td>
    <td><div class="table-row-actions">${canEdit ? `<button class="text-button" type="button" data-edit-wallet="${escapeHtml(wallet.id)}">编辑</button>` : ""}${isAdmin ? `<button class="text-button danger-text" type="button" data-delete-wallet="${escapeHtml(wallet.id)}">删除</button>` : ""}</div></td>
  </tr>`).join("");
  $("#walletEmpty").classList.toggle("hidden", state.wallets.length > 0);
  setTableVisible(body.closest("table"), state.wallets.length > 0);
  $$('[data-edit-wallet]', body).forEach((button) => button.addEventListener("click", () => openWalletDialog(state.wallets.find((wallet) => wallet.id === button.dataset.editWallet))));
  $$('[data-delete-wallet]', body).forEach((button) => button.addEventListener("click", () => deleteResource("wallet", button.dataset.deleteWallet)));
}

function poolProtocolLabel(protocol) {
  return { "stratum+tcp": "TCP", "stratum+ssl": "SSL / TLS", "stratum+tls": "TLS", pearl: "PEARL", quic: "QUIC" }[protocol] || protocol || "—";
}

function renderPools() {
  const body = $("#poolTableBody");
  if (!body) return;
  const pools = Array.isArray(state.pools) ? state.pools : [];
  const canEdit = ["operator", "admin"].includes(state.user?.role);
  const isAdmin = state.user?.role === "admin";
  body.innerHTML = pools.map((pool) => `<tr><td><strong>${escapeHtml(pool.name)}</strong><small class="table-subline">${escapeHtml(formatTime(pool.updated_at, false))}</small></td><td><span class="tag">${escapeHtml(pool.coin)}</span></td><td><code class="address-cell" title="${escapeHtml(pool.pool_url)}">${escapeHtml(pool.pool_url)}</code></td><td>${escapeHtml(poolProtocolLabel(pool.protocol))}</td><td>${pool.pool_password_configured ? "已设置" : "未设置"}</td><td>${escapeHtml(pool.note || "—")}</td><td>${escapeHtml(pool.created_by)}</td><td><div class="table-row-actions">${canEdit ? `<button class="text-button" type="button" data-edit-pool="${escapeHtml(pool.id)}">编辑</button>` : ""}${isAdmin ? `<button class="text-button danger-text" type="button" data-delete-pool="${escapeHtml(pool.id)}">删除</button>` : ""}</div></td></tr>`).join("");
  $("#poolEmpty").classList.toggle("hidden", pools.length > 0);
  setTableVisible(body.closest("table"), pools.length > 0);
  $$('[data-edit-pool]', body).forEach((button) => button.addEventListener("click", () => openPoolDialog(pools.find((pool) => pool.id === button.dataset.editPool))));
  $$('[data-delete-pool]', body).forEach((button) => button.addEventListener("click", () => deleteResource("pool", button.dataset.deletePool)));
}

function openPoolDialog(pool = null) {
  if (!["operator", "admin"].includes(state.user?.role)) return;
  resetResourceEditor($("#savePoolButton"), pool);
  $("#poolForm").reset();
  $("#poolError").textContent = "";
  state.editingPoolId = pool?.id || null;
  $("#poolDialogTitle").textContent = pool ? "编辑矿池" : "添加矿池";
  $("#savePoolButton").textContent = pool ? "保存修改" : "保存矿池";
  if (pool) {
    $("#poolName").value = pool.name || "";
    $("#poolCoin").value = pool.coin || "";
    $("#poolUrl").value = pool.pool_url || "";
    $("#poolPassword").value = pool.pool_password ?? "";
    $("#poolNote").value = pool.note || "";
  }
  $("#poolDialog").showModal();
}

async function savePool() {
  const button = $("#savePoolButton");
  const current = beginResourceSave(button);
  if (!current) return;
  const error = $("#poolError");
  error.textContent = "";
  try {
    const editing = state.editingPoolId;
    await api(editing ? `/api/pools/${encodeURIComponent(editing)}` : "/api/pools", {
      method: editing ? "PUT" : "POST",
      headers: editorHeaders(button, editing, state.pools),
      body: { name: $("#poolName").value.trim(), coin: $("#poolCoin").value.trim(),
        pool_url: $("#poolUrl").value.trim(), pool_password: $("#poolPassword").value,
        note: $("#poolNote").value.trim() },
    });
    if (!current()) return;
    $("#poolDialog").close();
    state.editingPoolId = null;
    toast("矿池记录已保存；已有飞行表不会自动改变或下发");
    await refreshAll(true);
  } catch (saveError) {
    if (current()) error.textContent = saveError.message;
  } finally {
    if (current()) button.disabled = false;
  }
}

function populateSavedPoolSelectors(leg) {
  for (const prefix of leg ? [leg] : ["flight", "flightSecondary"]) {
    const select = $(`#${prefix}SavedPool`);
    if (!select) continue;
    const walletId = $(`#${prefix}Wallet`)?.value;
    const coin = state.wallets.find(wallet => wallet.id === walletId)?.coin?.toUpperCase();
    const pools = coin && Array.isArray(state.pools) ? state.pools.filter(pool => pool.coin === coin) : [];
    const manual = prefix === "flight" ? "手工填写矿池地址" : "手工填写第二矿池地址";
    const html = `<option value="">${manual}</option>` + pools.map(pool =>
      `<option value="${escapeHtml(pool.id)}">${escapeHtml(pool.coin)} · ${escapeHtml(pool.name)} · ${escapeHtml(pool.pool_url)}</option>`
    ).join("");
    if (select.innerHTML === html) continue;
    const selected = select.value;
    select.innerHTML = html;
    select.value = pools.some((pool) => pool.id === selected) ? selected : "";
  }
}

function selectedSavedPool(selector, error) {
  const select = $(selector);
  const pool = state.pools.find((item) => item.id === select?.value);
  if (!pool) { if (select?.value) error.textContent = "所选矿池已不存在，请刷新后重试。"; return null; }
  if (typeof pool.pool_password !== "string") {
    error.textContent = "当前账号不能读取矿池密码，无法复制到飞行表。";
    select.value = "";
    return null;
  }
  return pool;
}

function applySavedPoolToFlight(prefix) {
  const secondary = prefix === "flightSecondary";
  const selector = secondary ? "#flightSecondarySavedPool" : "#flightSavedPool";
  const error = $("#flightError");
  error.textContent = "";
  if (!$(selector).value) return;
  const pool = selectedSavedPool(selector, error);
  if (!pool) return;
  const walletId = $(secondary ? "#flightSecondaryWallet" : "#flightWallet").value;
  const wallet = state.wallets.find((item) => item.id === walletId);
  if (!wallet || wallet.coin.toUpperCase() !== pool.coin) {
    error.textContent = `请先明确选择 ${pool.coin} 钱包；选择矿池不会自动更换钱包。`;
    $(selector).value = "";
    return;
  }
  const minerType = $(secondary ? "#flightSecondaryMinerType" : "#flightMinerType").value;
  const imported = minerType.startsWith("imported-") ? importedByProfile(minerType) : null;
  if (imported && scriptPoolReason(imported,pool.pool_url)) {
    error.textContent=scriptPoolReason(imported,pool.pool_url);
    $(selector).value="";
    return;
  }
  if (pool.protocol === "pearl" && minerType !== "pearlminer" && imported?.launch.preset !== "pearlminer") {
    error.textContent = "pearl:// 矿池地址仅适用于 Pearl Miner，请选择兼容软件或另一矿池。";
    $(selector).value = "";
    return;
  }
  $(secondary ? "#flightSecondaryPool" : "#flightPool").value = pool.pool_url;
  $(secondary ? "#flightSecondaryPoolPassword" : "#flightPoolPassword").value =
    imported && !imported.launch.flags.password ? "" : pool.pool_password;
  if (imported) syncManagedProtocolUI(prefix);
  toast(`已复制 ${pool.coin} 矿池到${secondary ? "第二矿工" : "主挖"}；保存前仍可核对原始地址与密码`);
}

const MINER_PACKAGE_TYPE_LABELS = Object.freeze({
  xmrig: "XMRig",
  srbminer: "SRBMiner-MULTI",
  pearlminer: "Pearl Miner",
});

// These names remain displayable on user history, but never re-enter a catalog.
const RETIRED_MINER_LABELS = Object.freeze({ lolminer: "lolMiner", forgeminer: "ForgeMiner", hiveos: "HiveOS", seine: "Seine" });

function minerPackageTypeLabel(minerType) {
  const normalized = String(minerType || "").trim().toLowerCase();
  return String(
    minerAdapterDefinition(normalized)?.display_name
    || (RETIRED_MINER_LABELS[normalized] ? `${RETIRED_MINER_LABELS[normalized]} · 已退休` : "")
    || MINER_PACKAGE_TYPE_LABELS[normalized]
    || "",
  ).trim();
}

function populateMinerPackageManagedTypeSelect(selectedType = "") {
  const select = $("#minerPackageManagedType");
  if (!select) return;
  const current = String(selectedType || select.value || "").trim().toLowerCase();
  const adapters = availableMinerAdapters();
  select.innerHTML = '<option value="">未归类（普通自定义包）</option>' + adapters.map((adapter) => {
    const minerType = String(adapter.miner_type || "").trim().toLowerCase();
    return `<option value="${escapeHtml(minerType)}" data-adapter-id="${escapeHtml(adapter.adapter_id || "")}">${escapeHtml(adapter.display_name || minerType)}</option>`;
  }).join("");
  if (current && !adapters.some((adapter) => String(adapter.miner_type || "").trim().toLowerCase() === current)) {
    select.insertAdjacentHTML("beforeend", `<option value="${escapeHtml(current)}" data-history-adapter="true">${escapeHtml(current)} · 历史适配器</option>`);
  }
  select.value = current;
}

function scriptVersionText(record) {
  return record?.script_version ? "脚本 " + record.script_version : "旧适配已停用";
}

function scriptPlatformLabel(os) {
  return ({windows:"Windows",linux:"Linux"})[os] || "未知平台";
}

function renderScriptLibrary() {
  const list = $("#minerScriptList");
  if (!list) return;
  $("#uploadMinerScript")?.classList.toggle("hidden",state.user?.role!=="admin");
  const scripts = state.minerScripts || [];
  const stale = state.minerScriptsStale || state.minerPackageCatalogStale;
  const count = $("#minerScriptCount");
  const versions = importedMinerVersions();
  const total = scripts.reduce((n, script) => n + script.bindings.length, 0);
  count.textContent = stale ? "读取失败" : `${scripts.length} 套 · 已绑定 ${total} 个原包`;
  const cards = stale ? "" : scripts.map(script => {
    const records = versions.filter(v => v.script_key === script.key);
    const profiles = new Set(records.map(v => v.miner_profile));
    const used = (state.flightSheets || []).filter(sheet => [sheet, sheet.secondary].some(s =>
      s?.miner_type === "imported" && !s.script_retired && profiles.has(s.miner_profile)));
    const github = new Set(records.filter(row=>row.origin==="github").map(row=>row.release));
    const releases = [...new Set(script.bindings.filter(b=>b.origin!=="github").map(b=>b.release))]
      .sort((a,b) => b.localeCompare(a,"en",{numeric:true}));
    const availability = [github.size ? "GitHub "+github.size+" 个版本" : "",
      releases.length ? "已上传 "+releases.length+" 个版本" : ""].filter(Boolean).join(" · ");
    const sourceStatus=catalogStatus(script);
    const platforms = script.platforms.map(os => {
      const bound = [...new Set(records.filter(v=>v.platforms[os]).map(versionChoice))];
      const available = bound.length>0;
      return `<span class="script-system${available ? " ready" : ""}">${scriptPlatformLabel(os)}${bound.length ? " · "+bound.length : ""}</span>`;
    }).join("");
    const algorithms = script.algorithms.slice(0,4).map(a => `<span>${escapeHtml(a.name)} <small>${escapeHtml(a.resource.toUpperCase())}</small></span>`).join("");
    return `<article class="script-item" data-script-key="${escapeHtml(script.key)}">
      <div class="script-name"><strong>${escapeHtml(script.name)}</strong><span>v${escapeHtml(script.script_version)}</span></div>
      <div class="script-algorithms" title="${escapeHtml(script.algorithms.map(a=>a.name).join(" · "))}">${algorithms}${script.algorithms.length>4 ? `<span class="script-extra-count">+${script.algorithms.length-4}</span>` : ""}</div>
      <div class="script-coverage">${platforms}</div>
      <div class="script-releases">${escapeHtml(availability || sourceStatus || "尚未绑定原包")}</div>
      <div class="script-actions"><small class="${used.length ? "linked" : ""}" title="${escapeHtml(used.map(s=>s.name).join("、"))}">${used.length ? used.length+" 张飞行表" : "未关联飞行表"}</small>
        <button type="button" class="text-button" data-manage-script="${escapeHtml(script.key)}">${state.user?.role==="admin"?"管理绑定":"查看原包"} <span aria-hidden="true">›</span></button>
      </div>
    </article>`;
  }).join("");
  const html = cards || `<p class="script-empty">${stale ? "脚本和原包信息暂时无法核对，请刷新重试。" : "还没有适配脚本。上传一套脚本，即可复用多个版本和算法。"}</p>`;
  if (list.renderedMarkup !== html) {
    list.innerHTML = html;
    list.renderedMarkup = html;
  }
}

function renderMinerPackages() {
  const body = $("#minerPackageTableBody");
  if (!body) return;
  renderScriptLibrary();
  const isAdmin = state.user?.role === "admin";
  rememberDisclosures(body);
  body.innerHTML = state.minerPackages.map((minerPackage) => {
    const sourceType = String(minerPackage.source_type || "external").toLowerCase();
    const sourceLabel = sourceType === "uploaded" ? "控制端托管" : sourceType === "imported" ? "控制端托管" : "外部地址（兼容）";
    const filename = minerPackage.original_filename || String(minerPackage.download_url || "").split("/").pop() || "—";
    const managedType = String(minerPackage.managed_miner_type || "").toLowerCase();
    const managedOs = String(minerPackage.managed_os_family || "").toLowerCase();
    const managedVariant = String(minerPackage.managed_variant || "").toLowerCase();
    const managedChannel = String(minerPackage.managed_channel || "").toLowerCase();
    const isTestPackage = ["test", "beta", "preview", "prerelease"].includes(managedChannel);
    const managedLabel = minerPackageTypeLabel(managedType);
    const classified = Boolean(managedLabel);
    const bindings = minerPackage.script_bindings || [];
    const imported = bindings[0];
    const reference = imported && state.minerScripts?.find(s=>s.key===imported.script_key)?.bindings.find(b=>b.package_id===minerPackage.id);
    const releaseLabel = reference?.origin==="github" && reference?.label==="官方" && !reference?.prerelease ? "官方" : "测试";
    const used = bindings.length || state.minerScripts?.some(s => s.bindings.some(b => b.package_id === minerPackage.id));
    const algorithmNames = bindings.map(s=>s.algorithm);
    const classification = imported
      ? [scriptPlatformLabel(imported.platform), ...algorithmNames.slice(0,2),
          algorithmNames.length>2 ? "另 "+(algorithmNames.length-2)+" 个算法" : ""].filter(Boolean).join(" · ")
      : classified ? [
        managedLabel,
        managedOs === "windows" ? "Windows" : (managedOs === "linux" ? "Linux" : ""),
        managedVariant ? managedVariant.toUpperCase() : "",
        managedChannel === "test" ? "测试版" : (managedChannel === "custom" ? "自定义包" : managedChannel),
      ].filter(Boolean).join(" · ")
      : "未归类";
    const displayName = classified ? managedLabel : minerPackage.name;
    const missing = minerPackage.storage_missing === true && sourceType === "uploaded";
    const repairing = state.minerPackageRepair?.id === minerPackage.id;
    const repair = missing && isAdmin && !minerPackage.retired && !RETIRED_MINER_LABELS[managedType]
      ? `<button type="button" class="text-button" data-repair-miner-package="${escapeHtml(minerPackage.id)}"${state.minerPackageRepair ? " disabled" : ""}>${repairing ? "正在补回…" : "补回原包"}</button>`
      : "";
    return `<tr>
      <td><strong>${escapeHtml(displayName)}</strong>${isTestPackage ? '<span class="tag package-channel">测试</span>' : ""}<small class="table-subline">版本 ${escapeHtml(imported?.release || minerPackage.version)}</small></td>
      <td><span class="tag">${escapeHtml(String(minerPackage.archive_type || "").toUpperCase())}</span></td>
      <td><span class="tag package-source ${escapeHtml(sourceType)}">${escapeHtml(sourceLabel)}</span><small class="table-subline" title="${escapeHtml(algorithmNames.join(" · "))}">${escapeHtml(classification)}</small>${imported ? `<small class="table-subline">${escapeHtml(imported.name)} · ${escapeHtml(scriptVersionText(imported))} · ${releaseLabel}</small>` : ""}</td>
      <td><code class="address-cell package-url" title="${escapeHtml(filename)}">${escapeHtml(filename)}</code><small class="table-subline">${formatBytes(minerPackage.file_size)}${missing ? ' <span class="danger-text">文件缺失</span>' : ""}</small>${repair}</td>
      <td>${escapeHtml(minerPackage.note || "—")}</td>
      <td>${escapeHtml(minerPackage.created_by || "—")}</td>
      <td>${isAdmin ? `<button class="text-button danger-text" data-delete-miner-package="${escapeHtml(minerPackage.id)}"${repairing || used ? " disabled" : ""}>删除</button>` : ""}</td>
    </tr>`;
  }).join("");
  restoreDisclosures(body);
  $("#minerPackageEmpty").classList.toggle("hidden", state.minerPackages.length > 0);
  setTableVisible(body.closest("table"), state.minerPackages.length > 0);
  if (!state.minerPackages.length && (state.minerScripts?.length || state.minerScriptsStale)) {
    body.closest(".table-wrap")?.classList.remove("hidden");
  }
  $$('[data-delete-miner-package]', body).forEach((button) => button.addEventListener("click", () => deleteResource("minerPackage", button.dataset.deleteMinerPackage)));
  $$('[data-repair-miner-package]', body).forEach((button) => button.addEventListener("click", () => repairMinerPackage(button.dataset.repairMinerPackage)));
}

function repairMinerPackage(id) {
  const epoch = state.authEpoch, token = state.token;
  const current = () => state.authEpoch === epoch && state.token === token && state.user?.role === "admin";
  const findMissing = () => state.minerPackages.find(item => item.id === id && !item.retired && item.storage_missing === true && item.source_type === "uploaded");
  const item = findMissing();
  if (!token || !current() || !item || state.minerPackageRepair) return;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".zip,.tar.gz,.tgz,application/zip,application/gzip";
  input.addEventListener("change", async () => {
    const file = input.files[0];
    if (!file || !current() || state.minerPackageRepair || findMissing()?.sha256 !== item.sha256) return;
    if (item.file_size && file.size !== item.file_size) {
      toast("文件大小与原包不符，请选择原始文件。", "error");
      return;
    }
    if (!window.confirm(`确认用所选文件补回「${item.name} ${item.version}」？\n服务器将核对原包的 SHA-256，保留原有引用。\n${item.sha256 || ""}`)) return;
    const request = {id};
    state.minerPackageRepair = request;
    renderMinerPackages();
    try {
      const result = await api(`/api/miner-packages/${encodeURIComponent(id)}/repair`, {
        method: "POST", headers: {"Content-Type": "application/octet-stream"},
        body: file, timeoutMs: LARGE_UPLOAD_TIMEOUT_MS,
      });
      if (!current()) return;
      if (result?.status !== "repaired" || result.id !== id || result.file_size !== file.size || result.sha256 !== item.sha256) {
        throw new Error("补回结果未确认，请刷新后核对。");
      }
      const repaired = findMissing();
      if (repaired?.sha256 === item.sha256) repaired.storage_missing = false;
      toast("矿工原包已补回，原有引用已保留。");
      await refreshAll(true);
    } catch (err) {
      if (current()) toast(err.message, "error");
    } finally {
      if (current() && state.minerPackageRepair === request) {
        state.minerPackageRepair = null;
        renderMinerPackages();
      }
    }
  }, {once: true});
  input.click();
}

function agentReleaseTargetLabel(release) {
  const platformValue = String(release?.platform || "").toLowerCase();
  const platform = platformValue === "windows" ? "Windows" : platformValue === "linux" ? "Linux" : String(release?.platform || "未知平台");
  const architecture = ["x86_64", "x64", "amd64"].includes(String(release?.architecture || "").toLowerCase())
    ? "x64"
    : String(release?.architecture || "未知架构");
  return `${platform} ${architecture}`;
}

function agentReleaseDigestMarkup(value, releaseId = "") {
  const digest = String(value || "");
  if (!digest) return "—";
  const shortDigest = digest.length > 22 ? `${digest.slice(0, 12)}…${digest.slice(-8)}` : digest;
  return `<details class="release-digest"${releaseId ? ` data-disclosure-key="${escapeHtml(disclosureKey("agent-release-table", releaseId, "digest", digest))}"` : ""}><summary><code>${escapeHtml(shortDigest)}</code></summary><code class="release-digest-full">${escapeHtml(digest)}</code></details>`;
}

function agentVersionParts(value) {
  const match = String(value || "").match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  return match ? match.slice(1).map(Number) : null;
}

function compareAgentVersions(left, right) {
  const leftParts = agentVersionParts(left);
  const rightParts = agentVersionParts(right);
  if (!leftParts || !rightParts) return null;
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index] - rightParts[index];
  }
  return 0;
}

function agentReleaseNeedsBootstrapV2(release) {
  const comparison = compareAgentVersions(release?.version, "0.9.0");
  return comparison !== null && comparison >= 0;
}

function agentBootstrapV2Ready(agent, platform) {
  const readiness = agent?.inventory?.agent_update_readiness;
  const bootstrap = readiness?.bootstrap;
  const names = platform === "windows"
    ? { launcher: "portable-agent.ps1", updater: "RigPilotAgentUpdater.ps1" }
    : { launcher: "RigPilotAgentLauncher.sh", updater: "RigPilotAgentUpdater.py" };
  return readiness?.schema_version === 1 && readiness.protocol === "agent_update.v1"
    && readiness.available === true && readiness.reason == null
    && bootstrap?.schema_version === 2 && bootstrap.protocol === "agent_bootstrap.v2"
    && bootstrap.platform === platform && bootstrap.immutable === true
    && Object.entries(names).every(([key, name]) => {
      const component = bootstrap[key];
      return component?.name === name && component.protocol_version === 2
        && typeof component.sha256 === "string" && /^[0-9a-f]{64}$/.test(component.sha256);
    });
}

function agentUpdateReadinessDetail(agent, platform) {
  const diagnostic = agent?.inventory?.agent_update_readiness;
  const reason = diagnostic?.schema_version === 1
    && diagnostic?.protocol === "agent_update.v1"
    && diagnostic?.available === false
    ? String(diagnostic.reason || "")
    : "";
  if (reason === "bootstrap_pair_mismatch") {
    return "Bootstrap 启动器和更新器不匹配，请在设备本地运行一次性维护包修复";
  }
  if (reason === "bootstrap_maintenance") {
    return "设备正在进行 Bootstrap 本地维护，在线更新已暂停。请等待维护完成并重新上报。";
  }
  const windowsReasons = {
    config_disabled: "本机配置已关闭 allow_agent_updates；请确认本地策略后再启用",
    marker_missing: "更新就绪标记缺失；请以管理员身份重新运行 Install-Autostart.bat",
    marker_invalid: "更新就绪标记与受信更新器不匹配；请以管理员身份重新运行 Install-Autostart.bat",
    root_mismatch: "Agent 未从受保护的 ProgramData 固定目录运行；请重新运行 Install-Autostart.bat 完成迁移",
    acl_or_owner_mismatch: "受保护安装目录的 ACL 或所有者不安全；请以管理员身份重新运行 Install-Autostart.bat 修复",
    helper_missing: "本地更新辅助组件缺失；请用最新版完整包覆盖后重新运行 Install-Autostart.bat",
    state_mismatch: "设备身份数据不在受保护数据目录；请重新运行 Install-Autostart.bat 修复安装",
    active_version_mismatch: "当前版本槽指针无效；请用最新版完整包修复安装",
    unsupported_runtime: "当前 Agent 运行方式不支持在线更新；请安装 Windows 便携完整包",
    unsafe_layout: "本地更新布局未通过安全检查；请以管理员身份重新运行 Install-Autostart.bat",
  };
  if (platform === "windows") {
    return windowsReasons[reason]
      || "未报告 agent_update.v1；请在设备检查受保护安装目录、allow_agent_updates，并以管理员身份重新运行 Install-Autostart.bat";
  }
  const linuxReasons = {
    config_disabled: "本机配置已关闭 allow_agent_updates；请确认本地策略后再启用",
    root_mismatch: "Agent 未从受保护的 systemd 固定目录运行；请安装最新版 Ubuntu 完整包一次",
    acl_or_owner_mismatch: "Linux 安装目录的所有者或权限不安全；请安装最新版 Ubuntu 完整包一次",
    helper_missing: "Linux 在线更新辅助组件缺失；请安装最新版 Ubuntu 完整包一次",
    state_mismatch: "设备身份数据不在受保护数据目录；请安装最新版 Ubuntu 完整包一次",
    active_version_mismatch: "当前 Linux 版本槽指针无效；请安装最新版 Ubuntu 完整包一次",
    unsupported_runtime: "当前 Agent 不是 root systemd 固定安装；请安装最新版 Ubuntu 完整包一次",
    unsafe_layout: "Linux 在线更新布局未通过安全检查；请安装最新版 Ubuntu 完整包一次",
  };
  return linuxReasons[reason]
    || "未报告 agent_update.v1；请在设备手动安装最新版 Ubuntu 完整包一次";
}

function agentUpdateEligibility(agent, release = null) {
  if (!agent) return { eligible: false, reason: "设备不存在" };
  if (deviceRuntimePreparationReason(agent)) return { eligible: false, reason: deviceRuntimePreparationReason(agent) };
  if (agent.status !== "online") return { eligible: false, reason: "设备不在线" };
  const osValue = String(agent.os_family || "").toLowerCase();
  const platform = ["windows", "win", "win32"].includes(osValue)
    ? "windows"
    : ["linux", "ubuntu", "debian"].includes(osValue) ? "linux" : "";
  if (!platform) {
    return { eligible: false, reason: "仅支持 Windows 或 Linux" };
  }
  const architecture = String(agent.inventory?.architecture || "").toLowerCase().replaceAll("-", "_");
  if (!["amd64", "x86_64", "x64"].includes(architecture)) {
    return { eligible: false, reason: "设备未报告 x86_64 架构" };
  }
  if (agentReleaseMatchesDevice(agent, release) && agentReleaseNeedsBootstrapV2(release)
      && !agentBootstrapV2Ready(agent, platform)) {
    const diagnostic = agent.inventory?.agent_update_readiness;
    if (diagnostic?.available === false && (["bootstrap_pair_mismatch", "bootstrap_maintenance"].includes(diagnostic.reason)
        || diagnostic.bootstrap?.protocol === "agent_bootstrap.v2"
        || agentReleaseNeedsBootstrapV2({ version: agent.agent_version }))) {
      return {
        eligible: false, localMaintenance: diagnostic.reason === "bootstrap_pair_mismatch",
        reason: agentUpdateReadinessDetail(agent, platform),
      };
    }
    return {
      eligible: false, localMaintenance: true,
      reason: "Agent 0.9.0 及以上版本需要 Bootstrap v2。请先在设备本地运行一次性维护包，待设备重新上报后再检查更新。",
    };
  }
  const linuxBridgeComparison = compareAgentVersions(agent.agent_version, "0.6.7");
  if (platform === "linux" && linuxBridgeComparison !== null && linuxBridgeComparison < 0) {
    return { eligible: false, reason: "Linux Agent 0.6.6 或更早版本可能仍含旧更新桥；请手动安装 0.6.8 完整包一次" };
  }
  if (!Array.isArray(agent.capabilities) || !agent.capabilities.includes("agent_update.v1")) {
    return { eligible: false, reason: agentUpdateReadinessDetail(agent, platform) };
  }
  if (["requesting", "queued"].includes(state.agentUpdateRequests[agent.id]?.status)) {
    return { eligible: false, reason: "此设备的更新请求正在处理" };
  }
  if (state.agentUpdates.some((update) => update.agent_id === agent.id && ["queued", "dispatched", "activating"].includes(update.status))) {
    return { eligible: false, reason: "已有被控端更新正在进行" };
  }
  if (state.commands.some((command) => command.agent_id === agent.id && ["queued", "dispatched", "running"].includes(command.status))) {
    return { eligible: false, reason: "设备还有其他远程任务未完成" };
  }
  if (release) {
    if (release.deployable !== true || release.update_protocol !== "agent_update.v1") {
      return { eligible: false, reason: "旧版存档包仅可下载，不能远程下发" };
    }
    if (String(release.platform || "").toLowerCase() !== platform) {
      return { eligible: false, reason: `平台不匹配：设备为 ${platform === "windows" ? "Windows" : "Linux"}` };
    }
    if (!agentReleaseMatchesDevice(agent, release)) {
      return { eligible: false, reason: "平台或架构与更新包不匹配" };
    }
    const comparison = compareAgentVersions(release.version, agent.agent_version);
    if (comparison === 0) return { eligible: false, reason: "设备已是此版本" };
    if (comparison === null) return { eligible: false, reason: "无法比较版本号" };
    if (comparison < 0) return { eligible: false, reason: "禁止远程降级" };
  }
  return { eligible: true, reason: "兼容，可下发" };
}

const agentUpdateStatusLabels = {
  queued: "等待设备领取",
  dispatched: "已下发",
  activating: "正在替换并回连",
  succeeded: "更新成功",
  failed: "更新失败",
  cancelled: "已取消",
  expired: "等待回连超时",
};

function agentReleaseNotesLabel(notes) {
  const value = typeof notes === "string" ? notes.trim() : "";
  return value ? (historicalAgentReleaseNotes[value] || value) : "—";
}

function renderAgentReleases() {
  const body = $("#agentReleaseTableBody");
  if (!body) return;
  const isAdmin = state.user?.role === "admin";
  const platformFilter = $("#agentReleasePlatformFilter")?.value || "all";
  const releases = state.agentReleases.filter((release) => platformFilter === "all" || release.platform === platformFilter);
  const count = $("#releaseCount");
  if (count) count.textContent = String(releases.length);
  const markup = releases.map((release) => {
    const hasHistory = state.agentUpdates.some((update) => update.release_id === release.id);
    const platform = release.platform === "linux" ? "ubuntu" : release.platform === "windows" ? "windows" : "";
    const archive = release.platform === "linux" ? "TAR.GZ" : release.platform === "windows" ? "ZIP" : "";
    const id = escapeHtml(release.id);
    return `<tr>
      <td class="release-identity">
        <span class="os-badge ${platform}" aria-hidden="true"></span>
        <div><strong>RigPilot Agent <b>${escapeHtml(release.version)}</b></strong>
          <small class="release-readiness ${release.deployable ? "ready" : ""}">${!release.deployable ? "旧存档，仅下载" : agentReleaseNeedsBootstrapV2(release) ? "需 Bootstrap v2" : "支持在线更新"}</small>
        </div>
      </td>
      <td class="release-target"><span class="release-platform">${escapeHtml(agentReleaseTargetLabel(release))}</span><small>${archive}</small></td>
      <td class="release-archive"><code class="address-cell release-file" title="${escapeHtml(release.file_name)}">${escapeHtml(release.file_name)}</code><small>${formatBytes(release.size)}</small></td>
      <td class="release-hash"><span>SHA-256</span>${agentReleaseDigestMarkup(release.sha256, release.id)}</td>
      <td class="release-notes">${escapeHtml(agentReleaseNotesLabel(release.notes))}</td>
      <td class="release-owner"><span>${escapeHtml(release.created_by || "—")}</span><time>${escapeHtml(formatTime(release.created_at, false))}</time></td>
      <td class="release-actions"><div class="table-row-actions">
        <button class="text-button update-release-button" type="button" data-deploy-agent-release="${id}" ${release.deployable ? "" : 'disabled title="旧包没有更新清单，只能下载"'}><svg class="editor-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10 21 3l-7 18-3-8-8-3Zm8 3L21 3"/></svg>${release.deployable ? "指定设备下发" : "不可下发"}</button>
        <button class="text-button" type="button" data-download-agent-release="${id}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/></svg>下载</button>
        ${isAdmin ? `<button class="text-button danger-text" type="button" data-delete-agent-release="${id}" data-agent-release-version="${escapeHtml(release.version)}" ${hasHistory ? 'disabled title="已有更新历史，不能删除"' : ""}>删除</button>` : ""}
      </div></td>
    </tr>`;
  }).join("");
  if (body.renderedMarkup === markup) return;
  rememberDisclosures(body);
  body.innerHTML = markup;
  body.renderedMarkup = markup;
  restoreDisclosures(body);
  $("#agentReleaseEmpty").classList.toggle("hidden", releases.length > 0);
  setTableVisible(body.closest("table"), releases.length > 0);
  $$('[data-download-agent-release]', body).forEach((button) => button.addEventListener("click", () => downloadAgentRelease(button.dataset.downloadAgentRelease, button)));
  $$('[data-delete-agent-release]', body).forEach((button) => button.addEventListener("click", () => deleteAgentRelease(button.dataset.deleteAgentRelease, button.dataset.agentReleaseVersion)));
  $$('[data-deploy-agent-release]', body).forEach((button) => button.addEventListener("click", () => openAgentUpdateDialog(button.dataset.deployAgentRelease)));
}

function agentUpdateRetryTarget(update) {
  // A failed rollout is safely retryable when the device is back online on
  // the old version and a newer compatible release exists right now.  This
  // mirrors the dispatch dialog's own eligibility instead of a second rule.
  if (state.user?.role !== "admin" || !["failed", "expired"].includes(update.status)) return null;
  const agent = state.agents.find((item) => item.id === update.agent_id);
  if (!agent) return null;
  const release = latestCompatibleAgentRelease(agent);
  if (!release) return null;
  return agentUpdateEligibility(agent, release).eligible ? {agent, release} : null;
}

function renderAgentUpdates() {
  const body = $("#agentUpdateTableBody");
  if (!body) return;
  const filter = $("#agentUpdateStatusFilter")?.value || "all";
  const updates = state.agentUpdates.filter((update) => {
    const stalled = update.status === "activating" && Boolean(update.stalled_at);
    if (filter === "pending") return !stalled && ["queued", "dispatched", "activating"].includes(update.status);
    if (filter === "issues") return stalled || ["failed", "expired"].includes(update.status);
    return filter === "all" || filter === update.status;
  });
  const count = $("#updateCount");
  if (count) count.textContent = String(updates.length);
  const markup = updates.map((update) => {
    const canCancel = update.status === "queued";
    const stalled = update.status === "activating" && Boolean(update.stalled_at);
    const statusClass = update.status === "activating" ? (stalled ? "failed" : "running") : update.status;
    const statusText = update.status === "activating" && stalled
      ? "正在替换并回连 · 疑似卡滞"
      : agentUpdateStatusLabels[update.status] || update.status;
    const progress = update.status === "activating"
      ? stalled
        ? "新版已回连过但疑似卡滞（已回滚或未运行）；等待回滚上报或超时清算"
        : `目标版本稳定心跳 ${Math.min(Number(update.target_heartbeat_count) || 0, 2)}/2`
      : update.status === "succeeded" ? "已确认新版回连"
      : update.downloaded_at ? "包已请求" : "尚未下载";
    const retry = agentUpdateRetryTarget(update);
    return `<tr class="update-row is-${escapeHtml(statusClass)}">
      <td><strong>${escapeHtml(update.agent_name)}</strong><small class="table-subline update-agent-id">${escapeHtml(update.agent_id)}</small></td>
      <td><span class="update-versions"><span>${escapeHtml(update.source_version)}</span> → <strong>${escapeHtml(update.target_version)}</strong></span></td>
      <td><span class="command-status ${escapeHtml(statusClass)}">${escapeHtml(statusText)}</span><small class="table-subline">${escapeHtml(update.error || progress)}</small></td>
      <td><code class="address-cell release-file" title="${escapeHtml(update.file_name)}">${escapeHtml(update.file_name)}</code><small class="table-subline">${formatBytes(update.size)}</small></td>
      <td><strong>${escapeHtml(update.created_by || "—")}</strong><small class="table-subline">${escapeHtml(formatTime(update.created_at, false))}</small></td>
      <td>${canCancel ? `<button class="text-button danger-text" type="button" data-cancel-agent-update="${escapeHtml(update.command_id)}">取消</button>` : ""}${retry ? `<button class="text-button" type="button" data-agent-update-release="${escapeHtml(retry.release.id)}" data-agent-update-agent="${escapeHtml(retry.agent.id)}" title="重新下发更新（目标 Agent ${escapeHtml(retry.release.version)}）">重试更新</button>` : ""}</td>
    </tr>`;
  }).join("");
  if (updates.length && body.renderedMarkup === markup) return;
  body.innerHTML = markup;
  body.renderedMarkup = markup;
  $("#agentUpdateEmpty").classList.toggle("hidden", updates.length > 0);
  if (!updates.length) {
    const filtered = state.agentUpdates.length > 0;
    $("#agentUpdateEmpty h3").textContent = filtered ? "没有符合筛选条件的更新记录" : "还没有更新记录";
    $("#agentUpdateEmpty p").textContent = filtered ? "选择全部状态查看其他记录。" : "从版本卡片选择“指定设备下发”即可更新单台设备。";
  }
  setTableVisible(body.closest("table"), updates.length > 0);
  $$('[data-cancel-agent-update]', body).forEach((button) => button.addEventListener("click", () => cancelAgentUpdate(button.dataset.cancelAgentUpdate)));
  $$('[data-agent-update-release]', body).forEach((button) => button.addEventListener("click", () => {
    openAgentUpdateDialog(button.dataset.agentUpdateRelease, button.dataset.agentUpdateAgent);
  }));
}

function openAgentUpdateDialog(releaseId, preselectedAgentId = "") {
  if (state.user?.role !== "admin") return;
  const release = state.agentReleases.find((item) => item.id === releaseId);
  if (!release) return;
  const form = $("#agentUpdateForm");
  form.reset();
  form.updateView = {};
  setSingleUpdatePending(false);
  form.dataset.releaseId = release.id;
  $("#agentUpdateError").textContent = "";
  $("#agentUpdateEligibilityDetail").classList.remove("is-error");
  $("#agentUpdateReleaseSummary").innerHTML = `<strong>RigPilot Agent ${escapeHtml(release.version)}</strong><span>${escapeHtml(agentReleaseTargetLabel(release))} · ${escapeHtml(release.file_name)} · ${escapeHtml(formatBytes(release.size))}</span><code>SHA-256 ${escapeHtml(release.sha256)}</code>`;
  const selector = $("#agentUpdateAgent");
  const sortedAgents = [...state.agents].sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
  selector.innerHTML = '<option value="">请选择一台设备</option>' + sortedAgents.map((agent) => {
    const eligibility = agentUpdateEligibility(agent, release);
    const label = `${agent.name} · ${agent.id} · ${agent.agent_version || "未知版本"} · ${eligibility.reason}`;
    const selected = agent.id === preselectedAgentId ? "selected" : "";
    return `<option value="${escapeHtml(agent.id)}" ${eligibility.eligible ? "" : "disabled"} ${selected}>${escapeHtml(label)}</option>`;
  }).join("");
  if (preselectedAgentId && sortedAgents.some((agent) => agent.id === preselectedAgentId)) {
    syncAgentUpdateSelection();
  } else {
    $("#agentUpdateEligibilityDetail").textContent = sortedAgents.some((agent) => agentUpdateEligibility(agent, release).eligible)
      ? "请选择目标设备并再次核对设备 ID。"
      : "当前没有可远程更新的设备；未报告 agent_update.v1 的设备必须先手工引导一次。";
  }
  $("#agentUpdateDialog").showModal();
  $("#agentUpdateForm").scrollTop = 0;
}

function setSingleUpdatePending(pending) {
  $("#agentUpdateAgent").disabled = pending;
  $("#agentUpdateConfirm").disabled = pending;
  const button = $("#deployAgentReleaseButton");
  button.disabled = pending;
  button.textContent = pending ? "正在提交更新请求…" : "确认下发到此设备";
}

function syncAgentUpdateSelection() {
  $("#agentUpdateConfirm").checked = false;
  const release = state.agentReleases.find((item) => item.id === $("#agentUpdateForm").dataset.releaseId);
  const agent = state.agents.find((item) => item.id === $("#agentUpdateAgent").value);
  const detail = $("#agentUpdateEligibilityDetail");
  if (!agent) {
    detail.classList.remove("is-error");
    detail.textContent = "请选择目标设备。";
    return;
  }
  const eligibility = agentUpdateEligibility(agent, release);
  detail.textContent = `${agent.name} · ${agent.id} · 当前 ${agent.agent_version || "未知"} → 目标 ${release?.version || "未知"}：${eligibility.reason}`;
  detail.classList.toggle("is-error", !eligibility.eligible);
}

async function deployAgentRelease() {
  if (state.user?.role !== "admin") return;
  const form = $("#agentUpdateForm");
  const dialog = $("#agentUpdateDialog");
  const view = form.updateView;
  if (!view || !dialog.open || $("#deployAgentReleaseButton").disabled) return;
  const release = state.agentReleases.find((item) => item.id === form.dataset.releaseId);
  const agent = state.agents.find((item) => item.id === $("#agentUpdateAgent").value);
  const errorElement = $("#agentUpdateError");
  errorElement.textContent = "";
  if (!release || !agent) {
    errorElement.textContent = "请选择目标设备。";
    return;
  }
  const eligibility = agentUpdateEligibility(agent, release);
  if (!eligibility.eligible) {
    errorElement.textContent = eligibility.reason;
    return;
  }
  if (!$("#agentUpdateConfirm").checked) {
    errorElement.textContent = "请确认只向选中的这一台设备下发。";
    return;
  }
  const authEpoch = state.authEpoch;
  const requestId = ++state.agentUpdateRequestSequence;
  const pending = {
    status: "requesting", targetVersion: release.version, releaseId: release.id,
    commandId: null, serverCreatedAt: null, startedAt: Date.now(), authEpoch, requestId, error: "",
  };
  state.agentUpdateRequests[agent.id] = pending;
  renderDevices();
  setSingleUpdatePending(true);
  const ownsDialog = () => dialog.open && form.updateView === view && form.dataset.releaseId === release.id
    && $("#agentUpdateAgent").value === agent.id;
  const stillCurrent = () => state.authEpoch === authEpoch
    && state.user?.role === "admin"
    && state.agentUpdateRequests[agent.id] === pending;
  try {
    const queued = await api(`/api/agent-releases/${encodeURIComponent(release.id)}/deploy`, {
      method: "POST",
      body: { agent_id: agent.id },
    });
    if (!stillCurrent()) return;
    if (queued.agent_id !== agent.id || queued.release_id !== release.id
      || queued.target_version !== release.version || queued.status !== "queued"
      || !queued.command_id || !queued.created_at) throw new Error("控制端返回的更新任务与所选设备或版本不匹配");
    pending.status = "queued";
    pending.commandId = queued.command_id;
    pending.serverCreatedAt = String(queued.created_at);
    pending.startedAt = Date.now();
    renderDevices();
    if (ownsDialog()) dialog.close();
    toast(`已为 ${agent.name}（${agent.id}）排队更新 Agent ${release.version}`);
    await refreshAll(true);
  } catch (error) {
    if (!stillCurrent()) return;
    pending.status = "request_failed";
    pending.error = error.message;
    pending.startedAt = Date.now();
    renderDevices();
    if (ownsDialog()) errorElement.textContent = error.message;
    else toast(`${agent.name} 更新请求失败 · ${error.message}`, "error");
  } finally {
    if (form.updateView === view && authEpoch === state.authEpoch) setSingleUpdatePending(false);
  }
}

function openAgentBatchUpdateDialog() {
  if (state.user?.role !== "admin") return;
  const form = $("#agentBatchUpdateForm");
  form.reset();
  form.updateView = {};
  $("#agentBatchUpdateError").textContent = "";
  $("#agentBatchUpdateResults").innerHTML = "";
  $("#agentBatchUpdateResults").classList.add("hidden");
  const releases = state.agentReleases
    .filter((release) => release.deployable === true && release.update_protocol === "agent_update.v1")
    .sort((left, right) => String(right.created_at || "").localeCompare(String(left.created_at || "")));
  $("#agentBatchUpdateRelease").innerHTML = '<option value="">请选择发布包</option>' + releases.map((release) =>
    `<option value="${escapeHtml(release.id)}">RigPilot Agent ${escapeHtml(release.version)} · ${escapeHtml(agentReleaseTargetLabel(release))} · ${escapeHtml(release.file_name)}</option>`
  ).join("");
  $("#agentBatchUpdateAgents").innerHTML = releases.length
    ? '<div class="batch-choice-empty">选择发布包后才会列出设备，且默认一台也不选。</div>'
    : '<div class="batch-choice-empty">当前没有支持 agent_update.v1 的可下发发布包。</div>';
  $("#agentBatchUpdateEligibilityDetail").textContent = releases.length ? "请先选择发布包。" : "请先上传可远程下发的被控端包。";
  $("#agentBatchUpdateSelectedCount").textContent = "已选择 0 台";
  syncAgentBatchUpdateSelection();
  $("#agentBatchUpdateDialog").showModal();
  $("#agentBatchUpdateForm").scrollTop = 0;
}

function renderAgentBatchUpdateAgents() {
  const release = state.agentReleases.find((item) => item.id === $("#agentBatchUpdateRelease").value);
  const container = $("#agentBatchUpdateAgents");
  $("#agentBatchUpdateError").textContent = "";
  $("#agentBatchUpdateResults").innerHTML = "";
  $("#agentBatchUpdateResults").classList.add("hidden");
  if (!release) {
    container.innerHTML = '<div class="batch-choice-empty">选择发布包后才会列出设备，且默认一台也不选。</div>';
    $("#agentBatchUpdateEligibilityDetail").textContent = "请先选择发布包。";
    syncAgentBatchUpdateSelection();
    return;
  }
  const agents = [...state.agents].sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
  container.innerHTML = agents.length ? agents.map((agent) => {
    const eligibility = agentUpdateEligibility(agent, release);
    return `<label class="batch-choice${eligibility.eligible ? "" : " is-disabled"}">
      <input type="checkbox" data-agent-batch-update="${escapeHtml(agent.id)}"${eligibility.eligible ? "" : " disabled"}>
      <span><strong>${escapeHtml(agent.name)}</strong><small>${escapeHtml(agent.id)} · 当前 ${escapeHtml(agent.agent_version || "未知")} → ${escapeHtml(release.version)} · ${escapeHtml(eligibility.reason)}</small></span>
    </label>`;
  }).join("") : '<div class="batch-choice-empty">当前没有已接入设备。</div>';
  $$("[data-agent-batch-update]", container).forEach((input) => input.addEventListener("change", () => {
    $("#agentBatchUpdateResults").replaceChildren();
    $("#agentBatchUpdateResults").classList.add("hidden");
    $("#agentBatchUpdateError").textContent = "";
    syncAgentBatchUpdateSelection();
  }));
  const eligibleCount = agents.filter((agent) => agentUpdateEligibility(agent, release).eligible).length;
  $("#agentBatchUpdateEligibilityDetail").textContent = eligibleCount
    ? `前端预筛选：${eligibleCount} 台设备当前可选；最终结果以控制端逐台校验为准。`
    : "当前没有通过前端预筛选的设备；未报告能力或版本过旧的设备仍保留单机兼容提示。";
  syncAgentBatchUpdateSelection();
}

function selectedAgentBatchUpdateItems() {
  return $$("[data-agent-batch-update]:checked", $("#agentBatchUpdateAgents"))
    .map((input) => state.agents.find((agent) => agent.id === input.dataset.agentBatchUpdate))
    .filter(Boolean);
}

function syncAgentBatchUpdateSelection() {
  const selected = selectedAgentBatchUpdateItems();
  $("#agentBatchUpdateSelectedCount").textContent = `已选择 ${selected.length} 台`;
  const busy = Boolean(state.updateBatchRequest);
  const release = $("#agentBatchUpdateRelease");
  const button = $("#deployAgentReleaseBatchButton");
  release.disabled = busy;
  $("#agentBatchUpdateAgents").inert = busy;
  button.textContent = busy ? "正在逐台提交…" : "确认批量更新";
  const pkg = state.agentReleases.find(item => item.id === release.value);
  button.disabled = busy || !pkg || !selected.length
    || selected.some(agent => !agentUpdateEligibility(agent, pkg).eligible);
}

function batchResponseEntries(response, key) {
  return Array.isArray(response?.[key]) ? response[key] : [];
}

function batchResponseMatch(entries, id, idKeys) {
  return entries.find((entry) => {
    if (typeof entry === "string") return entry === id;
    if (!entry || typeof entry !== "object") return false;
    return idKeys.some((key) => String(entry[key] || "") === id);
  });
}

function renderBatchOperationResults(target, selected, response, idKeys) {
  const results = batchResponseEntries(response, "results");
  const accepted = batchResponseEntries(response, "accepted");
  const rejected = batchResponseEntries(response, "rejected");
  target.innerHTML = selected.map((item) => {
    const direct = batchResponseMatch(results, item.id, idKeys);
    const acceptedEntry = batchResponseMatch(accepted, item.id, idKeys);
    const rejectedEntry = batchResponseMatch(rejected, item.id, idKeys);
    const entry = direct || rejectedEntry || acceptedEntry;
    const acceptedValue = direct && typeof direct.accepted === "boolean"
      ? direct.accepted
      : rejectedEntry ? false : Boolean(acceptedEntry || direct);
    const status = String(entry?.status || "");
    const successful = acceptedValue || ["accepted", "queued", "dispatched", "succeeded"].includes(status);
    const detail = typeof entry === "string"
      ? (successful ? "已接受" : "已拒绝")
      : String(entry?.reason || entry?.detail || entry?.message || entry?.error || status || (successful ? "已接受并进入队列" : "控制端未返回逐项原因"));
    return `<div class="batch-result ${successful ? "accepted" : "rejected"}"><span>${successful ? "✓" : "×"}</span><div><strong>${escapeHtml(item.label)}</strong><small>${escapeHtml(item.detail)}</small><p>${escapeHtml(detail)}</p></div></div>`;
  }).join("");
  target.classList.remove("hidden");
}

async function deployAgentReleaseBatch() {
  const dialog = $("#agentBatchUpdateDialog");
  const form = $("#agentBatchUpdateForm");
  if (state.user?.role !== "admin" || state.updateBatchRequest || !form.updateView || !dialog.open) return;
  const release = state.agentReleases.find((item) => item.id === $("#agentBatchUpdateRelease").value);
  const selected = selectedAgentBatchUpdateItems();
  const errorElement = $("#agentBatchUpdateError");
  errorElement.textContent = "";
  if (!release) {
    errorElement.textContent = "请先选择发布包。";
    return;
  }
  if (!selected.length) {
    errorElement.textContent = "请明确勾选至少一台设备；系统不会默认全选。";
    return;
  }
  const checked = $$("[data-agent-batch-update]:checked", $("#agentBatchUpdateAgents"));
  if (checked.length !== selected.length || new Set(selected.map(item => item.id)).size !== selected.length) {
    errorElement.textContent = "所选设备已变化，请重新选择发布包和目标设备。";
    return;
  }
  for (const agent of selected) {
    const eligibility = agentUpdateEligibility(agent, release);
    if (!eligibility.eligible) {
      errorElement.textContent = `${agent.name}：${eligibility.reason}。请重新核对选择。`;
      return;
    }
  }
  const names = selected.map((agent) => `${agent.name}（${agent.id}）`).join("\n");
  if (!window.confirm(`确认将 RigPilot Agent ${release.version} 下发到以下 ${selected.length} 台设备？\n\n${names}\n\n这些设备会分别停矿并进入更新流程；未勾选设备不受影响。`)) return;
  const request = { view: form.updateView, ids: selected.map(agent => agent.id) };
  state.updateBatchRequest = request;
  const ownsDialog = () => dialog.open && form.updateView === request.view
    && $("#agentBatchUpdateRelease").value === release.id
    && selectedAgentBatchUpdateItems().map(a => a.id).join(",") === request.ids.join(",");
  $("#agentBatchUpdateResults").replaceChildren();
  $("#agentBatchUpdateResults").classList.add("hidden");
  const authEpoch = state.authEpoch;
  const requestGroup = ++state.agentUpdateRequestSequence;
  const pendingById = new Map(selected.map((agent) => {
    const pending = { status: "requesting", targetVersion: release.version, releaseId: release.id,
      commandId: null, serverCreatedAt: null, startedAt: Date.now(), authEpoch, requestId: requestGroup, error: "" };
    state.agentUpdateRequests[agent.id] = pending;
    return [agent.id, pending];
  }));
  renderDevices();
  syncAgentBatchUpdateSelection();
  const stillCurrent = () => state.authEpoch === authEpoch && state.user?.role === "admin";
  try {
    const response = await api(`/api/agent-releases/${encodeURIComponent(release.id)}/deploy-batch`, {
      method: "POST",
      body: { agent_ids: selected.map((agent) => agent.id) },
    });
    if (!stillCurrent()) return;
    const accepted = batchResponseEntries(response, "accepted");
    const rejected = batchResponseEntries(response, "rejected");
    for (const agent of selected) {
      const pending = pendingById.get(agent.id);
      if (state.agentUpdateRequests[agent.id] !== pending) continue;
      const acceptedEntry = batchResponseMatch(accepted, agent.id, ["agent_id", "id"]);
      const rejectedEntry = batchResponseMatch(rejected, agent.id, ["agent_id", "id"]);
      if (acceptedEntry?.accepted === true && acceptedEntry.agent_id === agent.id
        && acceptedEntry.release_id === release.id && acceptedEntry.target_version === release.version
        && acceptedEntry.status === "queued" && acceptedEntry.command_id && acceptedEntry.created_at) {
        pending.status = "queued";
        pending.commandId = acceptedEntry.command_id;
        pending.serverCreatedAt = String(acceptedEntry.created_at);
      } else {
        pending.status = "request_failed";
        pending.error = String(rejectedEntry?.detail || "控制端未返回匹配的逐台更新任务");
      }
      pending.startedAt = Date.now();
    }
    renderDevices();
    if (ownsDialog()) renderBatchOperationResults(
      $("#agentBatchUpdateResults"),
      selected.map((agent) => ({ id: agent.id, label: agent.name, detail: agent.id })),
      response,
      ["agent_id", "id"],
    );
    toast(`Agent ${release.version} 批量更新已返回，${accepted.length} 台已排队，${rejected.length} 台被拒绝`);
    await refreshAll(true);
  } catch (error) {
    if (!stillCurrent()) return;
    for (const agent of selected) {
      const pending = pendingById.get(agent.id);
      if (state.agentUpdateRequests[agent.id] !== pending) continue;
      pending.status = "request_failed";
      pending.error = error.message;
      pending.startedAt = Date.now();
    }
    renderDevices();
    if (ownsDialog()) errorElement.textContent = error.message;
    else toast(`Agent ${release.version} 批量更新请求失败 · ${error.message}`, "error");
  } finally {
    if (state.updateBatchRequest === request) {
      state.updateBatchRequest = null;
      if (stillCurrent() && dialog.open) syncAgentBatchUpdateSelection();
    }
  }
}

function clearFlightBatchResults() {
  state.flightBatchView = {};
  $("#flightBatchApplyError").textContent = "";
  $("#flightBatchApplyResults").innerHTML = "";
  $("#flightBatchApplyResults").classList.add("hidden");
}

function flightBatchSubmitPending() {
  return Boolean(state.flightBatchRequest && state.flightBatchRequest.authEpoch === state.authEpoch);
}

function openFlightBatchApplyDialog() {
  if (!["admin", "operator"].includes(state.user?.role)) return;
  const form = $("#flightBatchApplyForm");
  form.reset();
  clearFlightBatchResults();
  syncFlightChoices(true, true);
  $("#flightBatchApplyEligibilityHint").textContent = "";
  $("#flightBatchApplyAgents").innerHTML = state.flightSheets.length
    ? '<div class="batch-choice-empty">选择飞行表后才会列出设备，且默认一台也不选。</div>'
    : '<div class="batch-choice-empty">当前还没有可用的飞行表。</div>';
  $("#flightBatchApplySelectedCount").textContent = "已选择 0 台";
  $("#applyFlightSheetBatchButton").disabled = true;
  $("#flightBatchApplyDialog").showModal();
}

function renderFlightBatchApplyAgents() {
  const sheet = state.flightSheets.find((item) => item.id === $("#flightBatchApplySheet").value);
  const container = $("#flightBatchApplyAgents");
  clearFlightBatchResults();
  if (!sheet) {
    container.innerHTML = '<div class="batch-choice-empty">选择飞行表后才会列出设备，且默认一台也不选。</div>';
    syncFlightBatchApplySelection();
    return;
  }
  const agents = [...filteredAgents()].sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
  container.innerHTML = agents.length ? agents.map((agent) => {
    const os = osLabel(agent);
    const eligibility = flightTargetEligibility(agent, sheet);
    return `<label class="batch-choice">
      <input type="checkbox" data-flight-batch-apply="${escapeHtml(agent.id)}"${eligibility.eligible ? "" : " disabled"}>
      <span><strong>${escapeHtml(agent.name)}</strong><small>${escapeHtml(agent.id)} · ${escapeHtml(statusLabel(agent.status))} · ${escapeHtml(os.short)} · Agent ${escapeHtml(agent.agent_version || "未知")}${eligibility.reason || eligibility.warning ? ` · ${escapeHtml(eligibility.reason || eligibility.warning)}` : ""}</small></span>
    </label>`;
  }).join("") : '<div class="batch-choice-empty">当前搜索与状态筛选下没有设备。</div>';
  $$("[data-flight-batch-apply]", container).forEach((input) => input.addEventListener("change", () => {
    clearFlightBatchResults();
    syncFlightBatchApplySelection();
  }));
  syncFlightBatchApplySelection();
}

function selectedFlightBatchApplyItems() {
  return $$("[data-flight-batch-apply]:checked", $("#flightBatchApplyAgents"))
    .map((input) => state.agents.find((agent) => agent.id === input.dataset.flightBatchApply))
    .filter(Boolean);
}

function syncFlightBatchApplySelection() {
  const revision = syncFlightChoices(true);
  const selected = selectedFlightBatchApplyItems();
  $("#flightBatchApplySelectedCount").textContent = `已选择 ${selected.length} 台`;
  const sheet = state.flightSheets.find((item) => item.id === $("#flightBatchApplySheet").value);
  const blocked = selected.map((agent) => ({ agent, eligibility: flightTargetEligibility(agent, sheet) })).find((item) => !item.eligibility.eligible);
  $("#applyFlightSheetBatchButton").disabled = flightBatchSubmitPending() || !revision || !sheet || selected.length === 0 || Boolean(blocked);
  $("#flightBatchApplyEligibilityHint").textContent = blocked
    ? `${blocked.agent.name}：${blocked.eligibility.reason}；请修改目标选择后再下发。`
    : "";
}

async function applyFlightSheetBatch() {
  if (!["admin", "operator"].includes(state.user?.role)) return;
  if (flightBatchSubmitPending()) return;
  const revision = syncFlightChoices(true);
  if (!revision) { syncFlightBatchApplySelection(); return; }
  const sheet = state.flightSheets.find((item) => item.id === $("#flightBatchApplySheet").value);
  const selected = selectedFlightBatchApplyItems();
  const errorElement = $("#flightBatchApplyError");
  errorElement.textContent = "";
  if (!sheet) {
    errorElement.textContent = "请先选择飞行表。";
    return;
  }
  const versionIssue = flightSheetVersionIssue(sheet);
  if (versionIssue) {
    errorElement.textContent = `${versionIssue}。请先编辑飞行表并选择当前可用版本。`;
    return;
  }
  if (!selected.length) {
    errorElement.textContent = "请明确勾选至少一台设备；系统不会默认全选。";
    return;
  }
  const blocked = selected.map((agent) => ({ agent, eligibility: flightTargetEligibility(agent, sheet) })).find((item) => !item.eligibility.eligible);
  if (blocked) { errorElement.textContent = `${blocked.agent.name}：${blocked.eligibility.reason}`; syncFlightBatchApplySelection(); return; }
  const names = selected.map((agent) => `${agent.name}（${agent.id}）`).join("\n");
  if (!window.confirm(`确认将飞行表“${sheet.name}”应用到以下 ${selected.length} 台设备？\n\n${names}\n\n控制端会逐台完整校验；未勾选设备不受影响。`)) return;
  const button = $("#applyFlightSheetBatchButton");
  const request = { authEpoch: state.authEpoch, view: state.flightBatchView };
  state.flightBatchRequest = request;
  const current = () => request.authEpoch === state.authEpoch && request.view === state.flightBatchView
    && $("#flightBatchApplyDialog").open;
  button.disabled = true;
  try {
    const response = await api(`/api/flight-sheets/${encodeURIComponent(sheet.id)}/apply-batch`, {
      method: "POST",
      headers: {"X-RigPilot-Flight-Revision": revision},
      body: { agent_ids: selected.map((agent) => agent.id) },
    });
    if (current()) {
      renderBatchOperationResults(
        $("#flightBatchApplyResults"),
        selected.map((agent) => ({ id: agent.id, label: agent.name, detail: agent.id })),
        response,
        ["agent_id", "id"],
      );
      toast(`批量应用已逐台处理：${response.accepted_count || 0} 台进入队列，${response.rejected_count || 0} 台被拒绝`);
    }
    if (request.authEpoch === state.authEpoch) await refreshAll(true);
  } catch (error) {
    if (current()) {
      errorElement.textContent = error.message;
      if (error.status === 409) await refreshAll(true);
    }
  } finally {
    if (state.flightBatchRequest === request) {
      state.flightBatchRequest = null;
      if (request.authEpoch === state.authEpoch) syncFlightBatchApplySelection();
    }
  }
}
function miningControlBatchEligibility(agent, action) {
  if (!agent) return { eligible: false, reason: "设备不存在" };
  if (agent.status !== "online") return { eligible: false, reason: "设备离线，无法下发矿工控制任务" };
  if (!agentSupportsMiningControl(agent.agent_version)) return { eligible: false, reason: "需要 RigPilot Agent 0.5.2 或更高版本" };
  const status = miningStatusForAgent(agent);
  if (status?.configured !== true) return { eligible: false, reason: "设备尚未应用飞行表" };
  const hasPendingControl = Boolean(pendingMiningControlReason(agent));
  if (hasPendingControl) return { eligible: false, reason: "已有停止或重启挖矿任务正在执行" };
  const miningState = miningDisplayState(status, agent);
  if (action === "stop_mining" || miningState === "process_conflict") {
    const presentation = miningControlPresentation(agent, status, miningState);
    if (!presentation.stopActive) return { eligible: false, reason: presentation.stopReason || "当前没有可确认运行的矿工进程" };
  } else if (miningStatusUsesHiveos(status)) {
    return { eligible: false, reason: "HiveOS 已停止支持，不能重启该矿工" };
  } else {
    const reason = scriptRestartIssue(agent, status);
    if (reason) return { eligible: false, reason };
  }
  return { eligible: true, reason: "" };
}

function excludedMiningControlBatchAgents(action) {
  return filteredAgents()
    .map((agent) => ({ agent, eligibility: miningControlBatchEligibility(agent, action) }))
    .filter((item) => !item.eligibility.eligible)
    .map((item) => ({ agent: item.agent, reason: item.eligibility.reason }));
}

function miningControlBatchConfirmMessage(action, selected, excluded) {
  const actionLabel = action === "stop_mining" ? "停止挖矿" : "重启挖矿";
  const names = selected.map((agent) => `${agent.name}（${agent.id}）`).join("\n");
  const shownExcluded = excluded.slice(0, 20);
  const excludedLines = shownExcluded.map((item) => `${item.agent.name}（${item.agent.id}）：${item.reason}`).join("\n");
  const remaining = excluded.length - shownExcluded.length;
  const effectNote = action === "stop_mining"
    ? "停止矿工后会尝试把设备上的 NVML OC 恢复为硬件默认值；控制端保存的 OC 配置不会删除。恢复失败时任务会明确标记失败。"
    : "挖矿会短暂中断。";
  return `确认对以下 ${selected.length} 台设备执行批量${actionLabel}？\n\n${names}\n\n${effectNote}\n\n本次不会执行的设备（${excluded.length} 台）：\n${excludedLines || "无"}${remaining > 0 ? `\n…以及其他 ${remaining} 台设备` : ""}\n\n控制端会逐台完整校验；未勾选设备不受影响。`;
}

function openMiningControlBatchDialog(action) {
  if (!["admin", "operator"].includes(state.user?.role)) return;
  if (!["stop_mining", "restart_mining"].includes(action)) return;
  state.miningBatchView = {};
  state.miningControlBatchAction = action;
  const form = $("#miningControlBatchForm");
  form.reset();
  $("#miningControlBatchError").textContent = "";
  $("#miningControlBatchResults").innerHTML = "";
  $("#miningControlBatchResults").classList.add("hidden");
  const isStop = action === "stop_mining";
  $("#miningControlBatchTitle").textContent = isStop ? "批量停止挖矿" : "批量重启挖矿";
  $("#miningControlBatchWarning").textContent = isStop
    ? "逐台明确勾选目标设备。控制端会对每台设备分别执行与单机停止挖矿完全相同的在线、被控端版本与任务冲突校验；停止后 NVML OC 会尝试恢复硬件默认值。"
    : "逐台明确勾选目标设备。控制端会对每台设备分别执行与单机重启挖矿完全相同的在线、被控端版本与任务冲突校验。";
  $("#miningControlBatchSubmitButton").textContent = isStop ? "确认批量停止挖矿" : "确认批量重启挖矿";
  renderMiningControlBatchAgents();
  $("#miningControlBatchDialog").showModal();
}

function renderMiningControlBatchAgents() {
  const action = state.miningControlBatchAction;
  const container = $("#miningControlBatchAgents");
  $("#miningControlBatchError").textContent = "";
  $("#miningControlBatchResults").innerHTML = "";
  $("#miningControlBatchResults").classList.add("hidden");
  const agents = [...filteredAgents()].sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
  container.innerHTML = agents.length ? agents.map((agent) => {
    const os = osLabel(agent);
    const eligibility = miningControlBatchEligibility(agent, action);
    return `<label class="batch-choice">
      <input type="checkbox" data-mining-control-batch="${escapeHtml(agent.id)}"${eligibility.eligible ? "" : " disabled"}>
      <span><strong>${escapeHtml(agent.name)}</strong><small>${escapeHtml(agent.id)} · ${escapeHtml(statusLabel(agent.status))} · ${escapeHtml(os.short)} · Agent ${escapeHtml(agent.agent_version || "未知")}${eligibility.reason ? ` · ${escapeHtml(eligibility.reason)}` : ""}</small></span>
    </label>`;
  }).join("") : '<div class="batch-choice-empty">当前搜索与状态筛选下没有设备。</div>';
  $$("[data-mining-control-batch]", container).forEach((input) => input.addEventListener("change", () => {
    $("#miningControlBatchError").textContent = "";
    $("#miningControlBatchResults").replaceChildren();
    $("#miningControlBatchResults").classList.add("hidden");
    syncMiningControlBatchSelection();
  }));
  syncMiningControlBatchSelection();
}

function selectedMiningControlBatchItems() {
  return $$("[data-mining-control-batch]:checked", $("#miningControlBatchAgents"))
    .map((input) => state.agents.find((agent) => agent.id === input.dataset.miningControlBatch))
    .filter(Boolean);
}

function syncMiningControlBatchSelection() {
  const selected = selectedMiningControlBatchItems();
  $("#miningControlBatchSelectedCount").textContent = `已选择 ${selected.length} 台`;
  const blocked = selected.map((agent) => ({ agent, eligibility: miningControlBatchEligibility(agent, state.miningControlBatchAction) })).find((item) => !item.eligibility.eligible);
  const pending = Boolean(state.miningBatchRequest);
  $("#miningControlBatchAgents").inert = pending;
  $("#miningControlBatchSubmitButton").disabled = pending || selected.length === 0 || Boolean(blocked);
  const excluded = excludedMiningControlBatchAgents(state.miningControlBatchAction);
  $("#miningControlBatchEligibilityHint").textContent = pending ? "上一笔批量操作正在提交，完成后可继续选择。" : blocked
    ? `${blocked.agent.name}：${blocked.eligibility.reason}；请修改勾选后再执行。`
    : excluded.length
      ? `前端预筛选已排除 ${excluded.length} 台设备（离线、被控端过旧或已有未完成任务）；最终结果以控制端逐台校验为准。`
      : "";
}

async function submitMiningControlBatch() {
  if (!["admin", "operator"].includes(state.user?.role) || state.miningBatchRequest) return;
  const action = state.miningControlBatchAction;
  if (!["stop_mining", "restart_mining"].includes(action)) return;
  const selected = selectedMiningControlBatchItems();
  const errorElement = $("#miningControlBatchError");
  errorElement.textContent = "";
  if (!selected.length) {
    errorElement.textContent = "请明确勾选至少一台设备；系统不会默认全选。";
    return;
  }
  const blocked = selected.map((agent) => ({ agent, eligibility: miningControlBatchEligibility(agent, action) })).find((item) => !item.eligibility.eligible);
  if (blocked) { errorElement.textContent = `${blocked.agent.name}：${blocked.eligibility.reason}`; syncMiningControlBatchSelection(); return; }
  if (!window.confirm(miningControlBatchConfirmMessage(action, selected, excludedMiningControlBatchAgents(action)))) return;
  const request = {epoch: state.authEpoch, view: state.miningBatchView, ids: new Set(selected.map(a => a.id))};
  state.miningBatchRequest = request;
  renderDevices();
  refreshSelectedAgentDrawer(true);
  const current = () => request.epoch === state.authEpoch && request.view === state.miningBatchView
    && state.miningControlBatchAction === action && $("#miningControlBatchDialog").open;
  syncMiningControlBatchSelection();
  try {
    const response = await api("/api/agents/commands/batch", {
      method: "POST",
      body: { action, agent_ids: selected.map((agent) => agent.id) },
    });
    if (!current()) {
      if (request.epoch === state.authEpoch) await refreshAll(true);
      return;
    }
    renderBatchOperationResults(
      $("#miningControlBatchResults"),
      selected.map((agent) => ({ id: agent.id, label: agent.name, detail: agent.id })),
      response,
      ["agent_id", "id"],
    );
    const actionLabel = action === "stop_mining" ? "停止挖矿" : "重启挖矿";
    toast(`批量${actionLabel}已逐台处理：${response.accepted_count || 0} 台进入队列，${response.rejected_count || 0} 台被拒绝`);
    await refreshAll(true);
  } catch (error) {
    if (current()) errorElement.textContent = error.message;
  } finally {
    if (state.miningBatchRequest === request) {
      state.miningBatchRequest = null;
      renderDevices();
      refreshSelectedAgentDrawer(true);
      if (request.epoch === state.authEpoch && $("#miningControlBatchDialog").open) syncMiningControlBatchSelection();
    }
  }
}
async function cancelAgentUpdate(commandId) {
  if (state.user?.role !== "admin" || !commandId) return;
  if (!window.confirm("只允许取消尚未被设备领取的更新任务。确认取消？")) return;
  try {
    await api(`/api/commands/${encodeURIComponent(commandId)}/cancel`, { method: "POST" });
    toast("被控端更新任务已取消");
    await refreshAll(true);
  } catch (error) {
    toast(error.message, "error");
  }
}

async function downloadAgentRelease(releaseId, button) {
  const release = state.agentReleases.find((item) => item.id === releaseId);
  if (!release || !state.token) return;
  const authEpoch = state.authEpoch, token = state.token;
  const stillCurrent = () => authEpoch === state.authEpoch && token === state.token;
  button.disabled = true;
  try {
    const archiveType = release.platform === "linux" ? "application/gzip" : "application/zip";
    const response = await fetch(`/api/agent-releases/${encodeURIComponent(release.id)}/download`, {
      headers: { Accept: archiveType, Authorization: `Bearer ${state.token}` },
    });
    if (!response.ok) {
      let detail = `下载失败 (${response.status})`;
      try {
        const document = await response.json();
        if (typeof document?.detail === "string") detail = document.detail;
      } catch {
        // The controller can also return a plain-text reverse-proxy error.
      }
      if (!stillCurrent()) return;
      if (response.status === 401) logout(false);
      toast(detail, "error");
      return;
    }
    if (!stillCurrent()) return;
    const blob = await response.blob();
    if (!stillCurrent()) return;
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = release.file_name || `RigPilotAgent-${release.version}.${release.platform === "linux" ? "tar.gz" : "zip"}`;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
    toast(`RigPilot Agent ${release.version} 已开始下载`);
  } catch (error) {
    if (stillCurrent()) toast(error.message, "error");
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}

async function deleteAgentRelease(releaseId, version) {
  if (state.user?.role !== "admin" || !releaseId) return;
  if (!window.confirm(`确认删除被控端版本 ${version || "未知"}？\n\n只会删除控制端保存的压缩包，不会停止、重启或修改任何被控端和矿工进程。`)) return;
  try {
    await api(`/api/agent-releases/${encodeURIComponent(releaseId)}`, { method: "DELETE" });
    toast(`被控端版本 ${version || "未知"} 已删除`);
    await refreshAll(true);
  } catch (error) {
    toast(error.message, "error");
  }
}

function managedMinerDefinition(minerType) {
  if (RETIRED_MINER_LABELS[minerType]) return null;
  return state.managedMiners.find((item) => item.id === minerType) || null;
}

function managedMinerVersions(definition) {
  if (!definition) return [];
  const source = Array.isArray(definition.versions) && definition.versions.length
    ? definition.versions
    : (definition.version ? [{
      version: definition.version,
      assets: definition.assets || Object.fromEntries((definition.supported_os || []).map((platform) => [platform, {}])),
    }] : []);
  const unique = [];
  source.forEach((item) => {
    const version = String(item?.version || "").trim();
    if (version && !unique.some((candidate) => candidate.version === version)) unique.push({ ...item, version });
  });
  unique.sort((left, right) => {
    const leftParts = left.version.split(".").map((part) => Number.parseInt(part, 10) || 0);
    const rightParts = right.version.split(".").map((part) => Number.parseInt(part, 10) || 0);
    const length = Math.max(leftParts.length, rightParts.length);
    for (let index = 0; index < length; index += 1) {
      const difference = (rightParts[index] || 0) - (leftParts[index] || 0);
      if (difference) return difference;
    }
    return 0;
  });
  return unique;
}

function managedVersionIsPreview(version) {
  return Boolean(
    version?.origin === "local"
    || version?.label === "测试"
    || version?.prerelease
    || version?.is_prerelease
    || ["beta","preview","prerelease","test"].includes(String(version?.channel || "").toLowerCase())
    || Object.values(version?.assets || {}).some(asset=>String(asset?.package_id || "").startsWith("test-"))
  );
}

function managedChannel(version) {
  if (!version) return "";
  if (managedVersionIsPreview(version)) return "测试";
  // Official status must come from the trusted catalog, not the file name.
  return version.origin==="github" || version.label==="官方" ? "官方" : "测试";
}

function managedVersionAsset(version, platform) {
  if (!version) return null;
  const assets = version.assets;
  if (Array.isArray(assets)) {
    return assets.find((asset) => [asset?.os_family, asset?.platform, asset?.os].includes(platform)) || null;
  }
  return assets?.[platform] || version?.[platform] || null;
}

function managedAssetFilename(asset) {
  if (!asset) return "";
  if (typeof asset === "string") return asset.split("/").pop() || asset;
  if (asset.filename) return String(asset.filename);
  if (asset.name) return String(asset.name);
  if (asset.download_url || asset.url) return String(asset.download_url || asset.url).split("/").pop() || "";
  return "";
}

function managedVersionEntry(minerType, version) {
  if (!version) return null;
  return managedMinerVersions(managedMinerDefinition(minerType)).find((item) => item.version === String(version)) || null;
}

function managedVersionIsAvailable(minerType, version) {
  if (!version || minerType === "generic") return true;
  const entry = managedVersionEntry(minerType, version);
  return Boolean(entry && ["windows", "linux", "linux-nvidia", "linux-amd"].some((platform) => {
    const asset = managedVersionAsset(entry, platform);
    return asset && asset.available !== false;
  }));
}

function managedVersionWslAsset(minerType, version) {
  const entry = managedVersionEntry(minerType, version);
  if (!entry) return null;
  return minerType === "pearlminer"
    ? (managedVersionAsset(entry, "linux-nvidia") || managedVersionAsset(entry, "linux"))
    : managedVersionAsset(entry, "linux");
}

function managedVersionOptionLabel(version, minerType = "") {
  const platforms = [];
  if (managedVersionAsset(version, "windows")) platforms.push("Windows");
  if (managedVersionAsset(version, "linux-nvidia") || managedVersionAsset(version, "linux")) platforms.push(minerType === "pearlminer" ? "Linux NVIDIA" : "Linux");
  if (managedVersionAsset(version, "linux-amd")) platforms.push("Linux AMD");
  const releaseLabel = managedChannel(version);
  const versionLabel = `${version.version} · ${releaseLabel}`;
  return `${versionLabel}${platforms.length ? ` · ${platforms.join(" / ")}` : " · 暂无平台包"}`;
}

function managedMinerLabel(minerType, version = "") {
  if (RETIRED_MINER_LABELS[minerType]) return `${RETIRED_MINER_LABELS[minerType]}${version ? ` ${version}` : ""} · 已退休`;
  const definition = managedMinerDefinition(minerType);
  if (definition) {
    const resolved=version || definition.latest_version || definition.version || "";
    const label=managedChannel(managedVersionEntry(minerType,resolved));
    return [definition.name,resolved,label].filter(Boolean).join(" · ");
  }
  const adapter = minerAdapterDefinition(minerType);
  if (adapter) return `${adapter.display_name || adapter.miner_type}${version ? ` ${version}` : ""}`.trim();
  return minerType === "generic" ? "旧版自定义" : `${minerType || "未知矿工"}${version ? ` ${version}` : ""} · 已移除或不受支持`;
}

function flightSheetVersionIssue(sheet) {
  if (sheet?.miner_type === "imported") return importedFlightIssue(sheet);
  const retiredType = [sheet?.miner_type, sheet?.secondary?.miner_type].find((type) => RETIRED_MINER_LABELS[type]);
  if (retiredType) return `${RETIRED_MINER_LABELS[retiredType]} 已退休；历史记录保留，请创建副本并明确选择当前支持的矿工后下发`;
  if (!sheet || sheet.miner_type === "generic") return "";
  if (!minerAdapterDefinition(sheet.miner_type) || !managedMinerDefinition(sheet.miner_type)) {
    return "该历史飞行表使用已移除或不受支持的矿工，必须改用当前支持的托管矿工后才能下发";
  }
  if (sheet.miner_version && !managedVersionIsAvailable(sheet.miner_type, sheet.miner_version)) {
    return `${managedMinerLabel(sheet.miner_type, sheet.miner_version)} 当前在控制端版本目录中不可用`;
  }
  const secondary = sheet.secondary;
  if (secondary?.miner_type && secondary.miner_type !== "generic" && (!minerAdapterDefinition(secondary.miner_type) || !managedMinerDefinition(secondary.miner_type))) {
    return "该历史飞行表的第二矿工已移除或不受支持，必须改用当前支持的托管矿工后才能下发";
  }
  if (secondary?.miner_version && !managedVersionIsAvailable(secondary.miner_type || "srbminer", secondary.miner_version)) {
    return `${managedMinerLabel(secondary.miner_type || "srbminer", secondary.miner_version)} 当前在控制端版本目录中不可用`;
  }
  return "";
}

function renderFlightSheets() {
  const body = $("#flightTableBody");
  if (!body) return;
  const isAdmin = state.user?.role === "admin";
  const canEdit = state.user?.role === "admin" || state.user?.role === "operator";
  body.innerHTML = state.flightSheets.map((sheet) => {
    const secondary = sheet.secondary && typeof sheet.secondary === "object" ? sheet.secondary : null;
    const primaryWalletName = sheet.wallet_name || "钱包已移除";
    const primaryWalletAddress = sheet.wallet_address || "";
    const secondaryWalletName = secondary?.wallet_name || "钱包已移除";
    const secondaryWalletAddress = secondary?.wallet_address || "";
    const primaryMiner = sheet.miner_type === "imported" ? importedFlightLabel(sheet)
      : managedMinerLabel(sheet.miner_type || "generic", sheet.miner_version);
    const secondaryMiner = secondary?.miner_type === "imported" ? importedFlightLabel(secondary)
      : secondary ? managedMinerLabel(secondary.miner_type || "generic", secondary.miner_version) : "";
    const versionIssue = flightSheetVersionIssue(sheet);
    const role = (label) => secondary ? `<span class="flight-card-leg-role">${label}</span>` : "";
    return `<tr class="flight-sheet-card ${secondary ? "has-secondary" : "single-miner"}">
      <td class="flight-card-title"><strong title="${escapeHtml(sheet.name)}">${escapeHtml(sheet.name)}</strong>${sheet.miner_type === "hiveos" ? '<span class="hiveos-badge">HiveOS</span>' : ""}</td>
      <td class="flight-card-coin flight-card-data" data-label="币种"><div class="flight-card-leg-list"><div class="flight-card-leg-row">${role("主挖")}<strong>${escapeHtml(sheet.coin)}</strong></div>${secondary ? `<div class="flight-card-leg-row">${role("副挖")}<strong>${escapeHtml(secondary.coin)}</strong></div>` : ""}</div></td>
      <td class="flight-card-miner flight-card-data" data-label="挖矿软件"><div class="flight-card-leg-list"><div class="flight-card-leg-row">${role("主挖")}<code title="${escapeHtml(primaryMiner)}">${escapeHtml(primaryMiner)}</code></div>${secondary ? `<div class="flight-card-leg-row">${role("副挖")}<code title="${escapeHtml(secondaryMiner)}">${escapeHtml(secondaryMiner)}</code></div>` : ""}</div></td>
      <td class="flight-card-wallet flight-card-data" data-label="钱包"><div class="flight-card-leg-list"><div class="flight-card-leg-row">${role("主挖")}<div class="flight-card-wallet-copy"><strong class="flight-card-wallet-name" title="${escapeHtml(primaryWalletName)}">${escapeHtml(primaryWalletName)}</strong><code class="address-cell" title="${escapeHtml(primaryWalletAddress)}">${escapeHtml(primaryWalletAddress || "公开地址不可用")}</code></div></div>${secondary ? `<div class="flight-card-leg-row">${role("副挖")}<div class="flight-card-wallet-copy"><strong class="flight-card-wallet-name" title="${escapeHtml(secondaryWalletName)}">${escapeHtml(secondaryWalletName)}</strong><code class="address-cell" title="${escapeHtml(secondaryWalletAddress)}">${escapeHtml(secondaryWalletAddress || "公开地址不可用")}</code></div></div>` : ""}</div></td>
      <td class="flight-card-pool flight-card-data" data-label="矿池"><div class="flight-card-leg-list"><div class="flight-card-leg-row">${role("主挖")}<code class="address-cell" title="${escapeHtml(sheet.pool_url)}">${escapeHtml(sheet.pool_url)}</code></div>${secondary ? `<div class="flight-card-leg-row">${role("副挖")}<code class="address-cell" title="${escapeHtml(secondary.pool_url)}">${escapeHtml(secondary.pool_url)}</code></div>` : ""}</div></td>
      <td class="flight-card-devices" data-label="使用设备"><strong class="flight-device-count">${Number(sheet.configured_device_count ?? sheet.device_count) || 0}</strong><small class="table-subline">已配置设备</small>${Number(sheet.unconfirmed_device_count) > 0 ? `<span class="sheet-field assignment-pending" title="暂未上报完整配置，仍保留上次绑定">含 ${Number(sheet.unconfirmed_device_count)} 台待确认</span>` : ""}</td>
      <td class="flight-card-actions">${versionIssue ? `<span class="flight-card-warning" role="img" aria-label="${escapeHtml(versionIssue)}" title="${escapeHtml(versionIssue)}">!</span>` : ""}${canEdit ? `<button class="text-button" type="button" data-edit-flight="${escapeHtml(sheet.id)}">编辑</button>` : ""}${isAdmin ? `<button class="text-button danger-text" type="button" data-delete-flight="${escapeHtml(sheet.id)}">删除</button>` : ""}</td>
    </tr>`;
  }).join("");
  $("#flightEmpty").classList.toggle("hidden", state.flightSheets.length > 0);
  setTableVisible(body.closest("table"), state.flightSheets.length > 0);
  $$('[data-edit-flight]', body).forEach((button) => button.addEventListener("click", () => openFlightDialog(button.dataset.editFlight)));
  $$('[data-delete-flight]', body).forEach((button) => button.addEventListener("click", () => deleteResource("flight", button.dataset.deleteFlight)));
}

function gpuOcEditSummary(setting) {
  const labels = { power_limit_w: "Power Limit", core_clock_offset_mhz: "Core Offset", core_clock_lock_mhz: "Lock Core",
    memory_clock_offset_mhz: "Memory Offset", memory_clock_lock_mhz: "Lock Memory", fan_percent: "Fan" };
  const reset = Object.keys(labels).filter((field) => Object.hasOwn(setting, field) && setting[field] === null)
    .map((field) => `${labels[field]} 恢复默认`);
  return [gpuOcParameterSummary(setting), ...reset].filter(Boolean).join(" · ");
}

function gpuOcParameterSummary(setting, localized = false) {
  const labels = localized
    ? { power_limit_w: "功耗上限", core_clock_offset_mhz: "核心偏移", core_clock_lock_mhz: "核心锁频",
      memory_clock_offset_mhz: "显存偏移", memory_clock_lock_mhz: "显存锁频", fan_percent: "风扇" }
    : { power_limit_w: "Power Limit", core_clock_offset_mhz: "Core Offset", core_clock_lock_mhz: "Lock Core",
      memory_clock_offset_mhz: "Memory Offset", memory_clock_lock_mhz: "Lock Memory", fan_percent: "Fan" };
  const values = [];
  if (setting.power_limit_w != null) values.push(`${labels.power_limit_w} ${setting.power_limit_w} W`);
  if (setting.core_clock_offset_mhz != null) values.push(`${labels.core_clock_offset_mhz} ${setting.core_clock_offset_mhz >= 0 ? "+" : ""}${setting.core_clock_offset_mhz} MHz`);
  if (setting.core_clock_lock_mhz != null) values.push(`${labels.core_clock_lock_mhz} ${setting.core_clock_lock_mhz} MHz`);
  if (setting.memory_clock_offset_mhz != null) values.push(`${labels.memory_clock_offset_mhz} ${setting.memory_clock_offset_mhz >= 0 ? "+" : ""}${setting.memory_clock_offset_mhz} MHz`);
  if (setting.memory_clock_lock_mhz != null) values.push(`${labels.memory_clock_lock_mhz} ${setting.memory_clock_lock_mhz} MHz`);
  if (setting.fan_percent != null) values.push(`${labels.fan_percent} ${setting.fan_percent}%`);
  return values.join(" · ");
}

function gpuMetricIndex(gpu) {
  const raw = gpu?.index;
  const index = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : raw;
  return Number.isInteger(index) && index >= 0 && index <= 31 ? index : null;
}

function gpuMetricIsNvidia(gpu) {
  return gpuReportedVendor(gpu) === "nvidia";
}

function gpuMetricUuid(gpu) {
  const uuid = typeof gpu?.uuid === "string" ? gpu.uuid.trim() : "";
  return uuid.length >= 4 && uuid.length <= 128 && !/[\u0000-\u001f\u007f]/.test(uuid) ? uuid : null;
}

function gpuOcCapabilities(gpu) {
  if (Array.isArray(gpu?.oc_capabilities)) {
    return gpu.oc_capabilities.filter((field) => gpuOcFields.includes(field));
  }
  // Agent <=0.6.8 did not report a capability probe.  The nvidia-smi power
  // range is the only existing telemetry that confirms a useful read path;
  // do not guess support for offset, lock, or fan setters.
  const minimum = Number(gpu?.power_min_limit_w);
  const maximum = Number(gpu?.power_max_limit_w);
  return Number.isFinite(minimum) && Number.isFinite(maximum) && maximum >= minimum && maximum > 0
    ? ["power_limit_w"]
    : [];
}

function gpuOcProfiles(agent) {
  const status = miningStatusForAgent(agent);
  return Array.isArray(status?.gpu_oc_profiles)
    ? status.gpu_oc_profiles.filter((profile) => profile && typeof profile === "object" && Array.isArray(profile.settings))
    : [];
}

function gpuDesiredOcEntry(agent, gpu) {
  const desired = Array.isArray(agent?.desired_gpu_oc) ? agent.desired_gpu_oc : [];
  const uuid = gpuMetricUuid(gpu);
  return desired.find((entry) => (
    entry && typeof entry === "object"
    && entry.setting && typeof entry.setting === "object"
    && String(entry.gpu_uuid || "") === uuid
  )) || null;
}

function gpuMissingDesiredOcEntries(agent) {
  const desired = Array.isArray(agent?.desired_gpu_oc) ? agent.desired_gpu_oc : [];
  const gpus = agent?.metrics?.gpus;
  if (!Array.isArray(gpus)) return [];
  const reportedUuids = new Set(gpus.map(gpuMetricUuid).filter(Boolean));
  return desired.filter((entry) => {
    const uuid = gpuMetricUuid({ uuid: entry?.gpu_uuid });
    return Boolean(uuid && !reportedUuids.has(uuid));
  });
}

function gpuStandaloneOcSetting(agent, gpu) {
  const desired = gpuDesiredOcEntry(agent, gpu);
  if (desired) return desired.setting;
  const profile = gpuOcProfiles(agent).find((candidate) => (
    String(candidate?.source || "").toLowerCase() === "nvml"
    && String(candidate?.state || "").toLowerCase() === "applied_record"
  ));
  if (!profile) return null;
  return profile.settings.find((setting) => (
    setting && typeof setting === "object" && gpuOcSettingMatches(profile, setting, gpu)
  )) || null;
}

function compactGpuModel(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function gpuOcSettingMatches(profile, setting, gpu) {
  const source = String(profile?.source || "").toLowerCase();
  const index = gpuMetricIndex(gpu);
  if (source === "nvml") {
    const settingUuid = gpuMetricUuid(setting);
    const currentUuid = gpuMetricUuid(gpu);
    if (settingUuid || profile?.identity_complete === true) {
      return Boolean(settingUuid && currentUuid && settingUuid === currentUuid);
    }
    return Number(setting?.index) === index;
  }
  if (source !== "srbminer_cli") return false;
  if (typeof setting?.model_match === "string") {
    const matcher = compactGpuModel(setting.model_match);
    return matcher.length >= 2 && compactGpuModel(gpu?.name).includes(matcher);
  }
  if (setting?.nvml_index != null) return Number(setting.nvml_index) === index;
  if (setting?.uuid && gpuMetricUuid(gpu)) return String(setting.uuid) === gpuMetricUuid(gpu);
  if (setting?.pci_bus_id && gpu?.pci_bus_id) {
    return String(setting.pci_bus_id).toLowerCase() === String(gpu.pci_bus_id).toLowerCase();
  }
  // Legacy explicit SRBMiner IDs may differ from NVML indices on mixed-vendor
  // systems.  This fallback preserves existing all-NVIDIA rigs; new Agents can
  // report nvml_index/UUID/PCI identity to remove that ambiguity.
  return source === "srbminer_cli" && Number(setting?.index) === index;
}

function gpuActiveOcMarkup(agent, gpu) {
  const groups = new Map();
  const addRecord = (setting, label) => {
    const summary = gpuOcParameterSummary(setting, true);
    if (!summary) return;
    // Compare the exact reported fields rather than rounded display text.
    // An explicit reset, a missing field, and the value zero remain distinct.
    const key = JSON.stringify(gpuOcFields.map((field) => [
      Object.hasOwn(setting, field), setting[field],
    ]));
    if (!groups.has(key)) groups.set(key, { summary, sources: [] });
    const group = groups.get(key);
    if (!group.sources.includes(label)) group.sources.push(label);
  };
  const desired = gpuDesiredOcEntry(agent, gpu);
  const replayBlock = desired?.replay_block;
  const replayBlocked = replayBlock && typeof replayBlock === "object"
    && typeof desired?.intent_id === "string" && replayBlock.intent_id === desired.intent_id
    && ["hardware_reset_required", "hardware_fault", "recovery_failed", "state_persistence_failed",
      "legacy_reset_required", "agent_protection", "retry_exhausted"].includes(replayBlock.reason);
  if (desired) addRecord(desired.setting, replayBlocked ? "控制端已保存 · 自动重试已暂停" : "控制端已保存");
  const miningState = String(miningStatusForAgent(agent)?.state || "").toLowerCase();
  gpuOcProfiles(agent).forEach((profile) => {
    const source = String(profile.source || "").toLowerCase();
    const profileState = String(profile.state || "").toLowerCase();
    const minerCliSource = source === "srbminer_cli";
    if (minerCliSource && profileState !== "declared") return;
    if (source === "nvml" && profileState !== "applied_record") return;
    if (minerCliSource && !["running", "active", "starting"].includes(miningState)) return;
    const label = source === "srbminer_cli" ? "SRBMiner 参数声明" : source === "nvml" ? "NVML 最近成功下发" : "OC 参数";
    profile.settings.filter((setting) => setting && typeof setting === "object" && gpuOcSettingMatches(profile, setting, gpu))
      .forEach((setting) => addRecord(setting, label));
  });
  if (!groups.size) return '<div class="device-gpu-oc-records is-empty"><span>OC 记录</span><small>暂无已保存、参数声明或最近成功下发记录</small></div>';
  let replayMarkup = "";
  if (replayBlocked) {
    const recoveryLabels = { rolled_back: "上次尝试：参数已回滚", defaults_restored: "上次尝试：参数恢复默认",
      partial: "上次尝试：参数部分恢复", failed: "上次尝试：参数恢复未完成" };
    const pause = {
      agent_protection: "Agent 已保护这张卡，请排查显卡状态后重新保存",
      retry_exhausted: "连续应用失败，请核对参数后重新保存",
    }[replayBlock.reason];
    const facts = [pause || (replayBlock.reason === "legacy_reset_required" ? "旧 Agent 未上报恢复结果"
      : Object.hasOwn(recoveryLabels, replayBlock.recovery_status) ? recoveryLabels[replayBlock.recovery_status] : "恢复结果未确认")];
    if (replayBlock.hardware_reset_required === true) facts.push("上次尝试报告需要设备重置");
    if (replayBlock.hardware_identity_confirmed === false) facts.push("故障回执未确认硬件身份");
    if (!pause && replayBlock.state_reconciled === false) facts.push("Agent 记录同步未确认");
    const resetFields = new Set((Array.isArray(replayBlock.confirmed_reset) ? replayBlock.confirmed_reset : [])
      .filter((row) => row?.gpu_uuid === desired.gpu_uuid && Array.isArray(row.reset))
      .flatMap((row) => row.reset.filter((field) => gpuOcFields.includes(field))));
    if (resetFields.size) facts.push(`上次确认 ${resetFields.size} 项参数已复位`);
    const error = typeof replayBlock.error === "string" ? replayBlock.error : "该设置的自动重试已暂停";
    replayMarkup = `<div class="device-gpu-oc-record"><strong>自动重试已暂停</strong><span class="device-gpu-oc-parameters" title="${escapeHtml(error)}">${escapeHtml(error)}</span>`
      + `<div class="device-gpu-oc-sources">${facts.map((fact) => `<span class="device-gpu-oc-source">${escapeHtml(fact)}</span>`).join("")}</div></div>`;
  }
  return `<div class="device-gpu-oc-records">${[...groups.values()].map((group) => (
    `<div class="device-gpu-oc-record gpu-active-oc"><strong>OC 记录</strong><span class="device-gpu-oc-parameters">${group.summary.split(" · ").map((parameter) => `<span class="device-gpu-oc-parameter">${escapeHtml(parameter)}</span>`).join("")}</span>`
    + (group.sources.length > 1 ? '<span class="device-gpu-oc-match">参数一致</span>' : "")
    + `<div class="device-gpu-oc-sources">${group.sources.map((label) => `<span class="device-gpu-oc-source">${escapeHtml(label)}</span>`).join("")}</div>`
    + '</div>'
  )).join("")}${replayMarkup}</div>`;
}

function deviceNetworkMarkup(agent, detailed = false) {
  const clean = value => typeof value === "string" ? value.trim() : "";
  const publicIp = clean(agent?.public_ip);
  const localIps = Array.isArray(agent?.local_ip_addresses)
    ? agent.local_ip_addresses.map(clean).filter(Boolean) : [];
  const localLabel = localIps.length ? localIps.join(detailed ? "、" : ", ") : clean(agent?.local_ip);
  const node = clean(agent?.controller_node);
  const nodeLabel = agent?.status === "online" ? "当前节点" : "上次节点";
  const switchable = detailed && !controllerNodeBlocker(agent);
  const visible = !detailed || (agent?.id && state.drawerNetworkAgentId === agent.id);
  // A concealed value must not be recoverable from the text or a tooltip.
  const field = (value, fallback = "—") => {
    if (!value) return `<strong>${fallback}</strong>`;
    if (!visible) return '<strong class="is-masked" aria-label="地址已隐藏"></strong>';
    return `<strong>${escapeHtml(value)}</strong>`;
  };
  const ingress = detailed
    ? `<span class="device-node"><small>${nodeLabel}</small>${field(node, "待心跳确认")}
      <button type="button" class="text-button" id="openControllerNode" data-controller-node-open aria-haspopup="dialog">${switchable ? "切换节点" : "查看节点"}</button></span>`
    : "";
  return `<div class="device-network${detailed ? " detailed" : ""}">${ingress}<span><small>公网</small>${field(publicIp)}</span><span><small>局域网</small>${field(localLabel)}</span></div>`;
}

function setDrawerNetworkVisibility(show) {
  const agent = state.selectedAgent;
  const current = agent?.id && $("#drawerContent").dataset.agentId === agent.id;
  const overview = current && state.deviceDetailTab === "overview";
  const visible = Boolean(show && overview);
  const button = $("#drawerNetworkVisibility");
  const action = visible ? "隐藏" : "显示";
  button.hidden = !overview;
  button.setAttribute("aria-pressed", String(visible));
  button.setAttribute("aria-label", action + "公网 IP、局域网 IP 和节点地址");
  button.title = action + "网络地址";

  // Only update the address cards, keeping drafts, charts and scroll position intact.
  const id = visible ? agent.id : null;
  if (state.drawerNetworkAgentId === id) return;
  state.drawerNetworkAgentId = id;
  const region = $("#drawerNetwork");
  if (region) region.innerHTML = current ? deviceNetworkMarkup(agent, true) : "";
}

function controllerNodeIPv4(host) {
  // Match server.config and the Agent before any browser URL parsing can
  // reinterpret shorthand, octal or hex addresses.
  if (typeof host !== "string" || !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(host)) return false;
  const parts = host.split(".").map(Number);
  if (parts.some(n => n > 255)) return false;
  const [a, b, c] = parts;
  return !(a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99)))
    || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
    || (a === 203 && b === 0 && c === 113));
}

function controllerNodeSupport(agent) {
  if (typeof agent?.agent_version !== "string" || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(agent.agent_version)
      || !agentVersionAtLeast(agent.agent_version, [0, 8, 66]) || !Array.isArray(agent.capabilities)
      || !agent.capabilities.includes("controller_node.switch.v1")) return "";
  return agentVersionAtLeast(agent.agent_version, [0, 8, 67]) && agent.capabilities.includes("controller_node.ipv4.v1")
    ? "ipv4" : "dns";
}

function controllerNodeTaskActive(agent) {
  return ["requesting", "queued"].includes(state.agentUpdateRequests?.[agent.id]?.status)
    || state.agentUpdates?.some(job => job.agent_id === agent.id && ["queued", "dispatched", "activating"].includes(job.status))
    || state.commands?.some(cmd => cmd.agent_id === agent.id && ["queued", "dispatched", "running"].includes(cmd.status));
}

function controllerNodeBlocker(agent, snapshot = null, target = "") {
  if (state.user?.role !== "admin") return "仅管理员可以切换设备节点。";
  if (agent?.status !== "online" || snapshot?.online === false) return "设备离线，恢复心跳后才能切换。";
  const support = controllerNodeSupport(agent);
  const sourceIP = controllerNodeIPv4(agent.controller_node) || controllerNodeIPv4(snapshot?.current?.slice(8));
  if ((sourceIP || controllerNodeIPv4(target.slice(8))) && (support !== "ipv4" || snapshot?.supported === false)) {
    return "切换 IPv4 节点需要 Agent 0.8.67 或更高版本并上报 IPv4 切换能力。";
  }
  if (!support || snapshot?.supported === false) {
    return "设备尚未支持节点切换，需要 Agent 0.8.66 或更高版本并上报切换能力。";
  }
  if (!agent.controller_node || (snapshot && !snapshot.current)) return "等待设备上报当前节点。";
  if (controllerNodeTaskActive(agent)) {
    return "设备有未完成的任务或更新，请等待结束后再切换。";
  }
  if (!snapshot) return "";
  if (!snapshot.nodes.length) return "控制端暂未配置可切换的节点。";
  if (!snapshot.nodes.includes(snapshot.current)) return "当前节点不在可用列表中，暂不能切换。";
  if (snapshot.current !== "https://" + agent.controller_node) return "设备节点信息已变化，请刷新状态后重选。";
  if (snapshot.switch?.status === "pending") return "已有切换任务正在进行。";
  if (support !== "ipv4" && snapshot.nodes.every(url => url === snapshot.current || controllerNodeIPv4(url.slice(8)))) {
    return "其余节点均为 IPv4。请升级到 Agent 0.8.67 或更高版本并等待设备上报 IPv4 切换能力。";
  }
  return "";
}

function controllerNodeSnapshot(data) {
  // Accept only controller-listed origins; never construct third-party links.
  const origin = url => {
    if (typeof url !== "string" || !/^https:\/\/[a-z0-9.-]{3,253}\/?$/.test(url)) return null;
    const canonical = url.replace(/\/$/, "");
    const host = canonical.slice(8);
    const labels = host.split(".");
    if (/^(?:[0-9]+|0x[0-9a-f]*)$/.test(labels.at(-1))) return controllerNodeIPv4(host) ? canonical : null;
    return labels.length >= 2 && !/^(?:local|localhost)$/.test(labels.at(-1))
      && labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ? canonical : null;
  };
  if (!Array.isArray(data?.nodes) || data.nodes.length === 1 || data.nodes.length > 10) return null;
  const nodes = data.nodes.map(origin);
  const current = origin(data.current);
  if (new Set(nodes).size !== nodes.length || nodes.includes(null) || typeof data.online !== "boolean"
      || typeof data.supported !== "boolean" || (data.current !== null && !current)) return null;
  const job = data.switch;
  const destination = origin(job?.url);
  if (job !== null && (!job || typeof job.id !== "string" || !/^[0-9a-f]{32}$/.test(job.id) || !nodes.includes(destination)
      || !["pending", "succeeded", "failed", "expired"].includes(job.status))) return null;
  return {
    nodes, online: data.online, supported: data.supported, current,
    switch: job && {id: job.id, url: destination, status: job.status,
      reason: ["probe", "heartbeat", "persist", "invalid"].includes(job.reason) ? job.reason : null},
  };
}

function controllerNodeResult(snapshot) {
  const job = snapshot?.switch;
  if (!job) return {kind: "", text: ""};
  if (job.status === "pending") return {kind: "waiting", text: "等待设备验证目标节点并回传心跳。关闭窗口不会取消任务。"};
  if (job.status === "expired") return {kind: "error", text: "切换请求已过期，未确认目标心跳。"};
  if (job.status === "failed") {
    const reasons = {probe: "目标节点验证失败", heartbeat: "目标心跳未获确认", persist: "设备保存新节点失败", invalid: "设备未通过请求校验"};
    return {kind: "error", text: (Object.hasOwn(reasons, job.reason) ? reasons[job.reason] : "设备切换失败") + "，请核对设备上报的节点。"};
  }
  return snapshot.online && snapshot.current === job.url
    ? {kind: "success", text: "已确认目标节点心跳。"}
    : {kind: "waiting", text: "曾收到目标节点心跳，当前连接请以设备最新上报为准。"};
}

function controllerNodeSessionActive(view) {
  return state.controllerNodeView === view && view.dialog.open && state.selectedAgent?.id === view.agentId
    && view.authEpoch === state.authEpoch && view.token === state.token && !view.abort.signal.aborted;
}

function controllerLatencyBlocker(view, starting = true) {
  const agent = state.selectedAgent;
  if (state.user?.role !== "admin") return "仅管理员可以检测节点延迟。";
  if (agent?.status !== "online" || view.data?.online === false) return "请在设备上线后检测延迟。";
  if (typeof agent.agent_version !== "string" || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(agent.agent_version)
      || !agentVersionAtLeast(agent.agent_version, [0, 8, 68]) || !Array.isArray(agent.capabilities)
      || !agent.capabilities.includes("controller_node.latency.v1")) {
    return "检测延迟需要 Agent 0.8.68 或更高版本上报检测能力。";
  }
  if (!view.data || view.error || !view.data.nodes.includes(view.data.current)
      || view.data.current !== "https://" + agent.controller_node) return "待节点信息确认后可检测。";
  if (view.data.switch?.status === "pending" || (starting && controllerNodeTaskActive(agent))) return "请等待设备任务完成后再检测。";
  return "";
}

function controllerLatencyResults(rows, nodes) {
  const errors = {timeout: "超时", tls: "TLS 失败", connect: "连接失败", invalid: "响应异常", http: "HTTP 错误"};
  if (!Array.isArray(rows) || rows.length !== nodes.length) return null;
  const values = new Map();
  for (const row of rows) {
    if (!nodes.includes(row?.url) || values.has(row.url)) return null;
    if (Number.isInteger(row.ms) && row.ms >= 0 && row.ms <= 60000 && row.error === null) {
      values.set(row.url, {label: row.ms + " ms", kind: "ok"});
    } else if (row.ms === null && typeof row.error === "string" && Object.hasOwn(errors, row.error)) {
      values.set(row.url, {label: errors[row.error], kind: "error"});
    } else return null;
  }
  return values;
}

function discardControllerLatency(view) {
  if (!view.latency) return;
  window.clearTimeout(view.latency.timer);
  view.latency.abort.abort();
  view.latency = null;
}

function renderControllerLatency(view) {
  const blocked = controllerLatencyBlocker(view);
  if (view.latency && (controllerLatencyBlocker(view, false) || view.latency.current !== view.data.current
      || view.latency.nodes.length !== view.data.nodes.length
      || view.latency.nodes.some(url => !view.data.nodes.includes(url)))) {
    discardControllerLatency(view);
  }
  const task = view.latency;
  const button = $("[data-node-latency]", view.dialog);
  button.disabled = Boolean(blocked || view.busy || task?.pending);
  button.textContent = task?.restoring ? "读取中…" : task?.pending ? "检测中…" : "检测延迟";
  const note = $(".node-latency-note", view.dialog);
  let message = "从当前设备向每个节点各发起一次 HTTPS 请求，显示总耗时。";
  if (task?.pending) message = "等待设备检测并回传结果，最长 90 秒。";
  if (task?.restoring) message = "正在读取上次检测状态…";
  if (task?.values) {
    const count = [...task.values.values()].filter(v => v.kind === "ok").length;
    message = `${task.previous ? "上次检测" : "本次检测完成"}，${count}/${task.nodes.length} 个节点可达。耗时包含 HTTPS 握手。`;
  }
  note.textContent = task?.error || (task ? message : blocked || message);
  note.classList.toggle("error", Boolean(task?.error));
  // Keep the radio controls intact so measurements cannot clear a pending selection.
  $$(".node-latency", view.dialog).forEach((el, i) => {
    const value = task?.values?.get(view.data.nodes[i]);
    el.textContent = value?.label || (task?.pending && !task.restoring ? "检测中" : "");
    el.dataset.state = value?.kind || "";
    el.hidden = !el.textContent;
  });
}

function measureControllerLatency(view, restore = false) {
  if (!controllerNodeSessionActive(view) || view.busy || view.latency?.pending || controllerLatencyBlocker(view, !restore)) return;
  const previous = view.latency?.id;
  const task = {nodes: [...view.data.nodes], current: view.data.current, pending: true,
    restoring: restore, abort: new AbortController(), deadline: Date.now() + 90000};
  view.latency = task;
  const active = () => controllerNodeSessionActive(view) && view.latency === task && task.pending;
  const finish = (error = "") => {
    task.restoring = false;
    task.pending = false;
    task.error = error;
    renderControllerNode(view);
  };
  const expired = "检测已超时，未收到完整结果。";
  async function request(start) {
    if (!active()) return;
    const remaining = task.deadline - Date.now();
    if (remaining <= 0) return finish(expired);
    let reply;
    try {
      reply = await api(`/api/agents/${encodeURIComponent(view.agentId)}/controller-node/latency`, {
        signal: task.abort.signal, cache: "no-store", redirect: "error", timeoutMs: Math.min(10000, remaining),
        ...(start ? {method: "POST", body: {}} : {}),
      });
    } catch (err) {
      if (!active()) return;
      if (err.status === 403) return finish("当前账号没有检测权限。");
      if (err.status === 409) return finish("设备正在处理其他任务或已经开始检测，请稍后重试。");
      if (err.status === 429) return finish("检测过于频繁，请稍后重试。");
      if (start) return finish("未确认检测请求，请稍后重试。");
      if (task.restoring) return finish("上次检测状态暂不可用，请刷新状态。");
      if (err.status && err.status < 500) return finish("无法读取本次检测结果。");
      // A failed status read can be retried, but never repeat the POST.
      return poll();
    }
    if (!active()) return;
    const restoring = task.restoring;
    task.restoring = false;
    if (restoring && reply?.status === "idle" && reply.id === null && Array.isArray(reply.results) && !reply.results.length) {
      discardControllerLatency(view);
      return renderControllerNode(view);
    }
    if (typeof reply?.id !== "string" || !/^[0-9a-f]{32}$/.test(reply.id)
        || (start ? reply.id === previous : !restoring && reply.id !== task.id)) {
      return finish("检测记录已变化，本次结果未确认。");
    }
    task.id = reply.id;
    if (reply.status === "expired") return finish("检测已过期或被其他操作取消，可稍后重试。");
    if (reply.status === "pending" && Array.isArray(reply.results) && !reply.results.length) {
      if (restoring) renderControllerNode(view);
      return poll();
    }
    if (reply.status === "succeeded") {
      task.previous = restoring;
      task.values = controllerLatencyResults(reply.results, task.nodes);
      if (task.values) return finish();
    }
    finish("检测结果与节点列表不符，请刷新状态。");
  }
  function poll() {
    const remaining = task.deadline - Date.now();
    if (remaining <= 0) return finish(expired);
    task.timer = window.setTimeout(() => request(false), Math.min(3000, remaining));
  }
  renderControllerNode(view);
  void request(!restore);
}

function renderControllerNode(view) {
  if (!controllerNodeSessionActive(view)) return;
  const {dialog, data} = view;
  const current = data ? data.current : null;
  const waiting = data?.switch?.status === "pending";
  const blocked = data ? controllerNodeBlocker(state.selectedAgent, data) : "";
  const ipv4Ready = controllerNodeSupport(state.selectedAgent) === "ipv4";
  const ipv4Locked = url => !ipv4Ready && controllerNodeIPv4(url.slice(8));
  const editable = data && !blocked && !view.busy && !view.error && !waiting;
  if (!editable || !data.nodes.includes(view.target) || view.target === current || ipv4Locked(view.target)) view.target = "";
  const stateLabel = controllerNodeResult(data);
  const status = $(".node-switch-status", dialog);
  const target = data?.switch?.url;
  const prefix = view.error ? "" : target ? `目标 ${target.slice(8)} · ` : "";
  status.className = "node-switch-status " + (view.error ? "error" : view.sending ? "waiting" : stateLabel.kind);
  status.textContent = view.error || (view.sending ? "正在提交切换请求…" : prefix + stateLabel.text);
  status.hidden = !status.textContent;
  const last = data?.online === false ? "上次节点" : "当前节点";
  $(".node-switch-current", dialog).textContent = data ? `${last} · ${current || "待心跳确认"}`
    : view.busy ? "正在读取设备节点…" : "节点信息暂不可用";
  $(".node-switch-note", dialog).textContent = view.error ? "请刷新状态后再操作。"
    : waiting ? "请求有效期为 120 秒。切换失败时设备会退回原节点。"
    : blocked || (data?.nodes.some(ipv4Locked) ? "可在域名节点之间切换。使用 IPv4 需 Agent 0.8.67 或更高版本并上报 IPv4 切换能力。"
      : data ? "仅切换此设备。目标验证或切换失败时，设备会退回原节点。" : "");
  const list = $(".node-switch-options", dialog);
  const html = (data?.nodes || []).map(url => {
    const here = url === current;
    const ipv4 = controllerNodeIPv4(url.slice(8));
    const label = here ? (ipv4 ? "IPv4 · " + last : last) : ipv4 ? (ipv4Ready ? "IPv4" : "IPv4 · 需 0.8.67") : "";
    return `<label class="node-choice${here ? " current" : ""}">
      <input type="radio" name="controllerNodeTarget" value="${escapeHtml(url)}"${!editable || here || ipv4Locked(url) ? " disabled" : ""}>
      <span class="node-address">${escapeHtml(url.slice(8))}${label ? `<small>${label}</small>` : ""}</span>
      <span class="node-latency" hidden></span>
    </label>`;
  }).join("");
  // The drawer is rebuilt for each heartbeat. Keep the dialog and its radio
  // focus independent of those redraws while the same device remains selected.
  if (view.listMarkup !== html) {
    view.target = "";
    list.innerHTML = html;
    view.listMarkup = html;
    list.hidden = !html;
  }
  renderControllerLatency(view);
  const submit = $("[data-node-submit]", dialog);
  submit.hidden = !data || !!blocked || !!view.error || waiting;
  submit.disabled = !editable || !view.target || Boolean(view.latency?.pending);
  $("[data-node-refresh]", dialog).disabled = Boolean(view.busy || view.latency?.pending);
}

async function requestControllerNode(view, target = "") {
  if (!controllerNodeSessionActive(view) || view.busy) return;
  const previous = view.data?.switch;
  if (target) {
    const canSubmit = () => controllerNodeSessionActive(view) && !view.busy && !view.latency?.pending && !view.error && view.data
      && target !== view.data.current && view.data.nodes.includes(target) && view.target === target
      && !controllerNodeBlocker(state.selectedAgent, view.data, target);
    if (!canSubmit()) return;
    const name = String(state.selectedAgent.name).replace(/[\r\n]/g, " ");
    if (!window.confirm(`确认只切换设备“${name}”的控制端节点？\n设备 ID：${view.agentId}\n当前：${view.data.current}\n目标：${target}\n\n切换失败时设备会退回原节点。`)) return;
    if (!canSubmit()) return;
  }
  window.clearTimeout(view.timer);
  view.busy = true;
  view.sending = !!target;
  view.error = "";
  renderControllerNode(view);
  try {
    const reply = await api(`/api/agents/${encodeURIComponent(view.agentId)}/controller-node`, {
      signal: view.abort.signal, cache: "no-store", redirect: "error",
      ...(target ? {method: "POST", body: {url: target}} : {}),
    });
    if (!controllerNodeSessionActive(view)) return;
    const next = controllerNodeSnapshot(reply);
    if (!next || (target && (!next.switch || next.switch.url !== target || next.switch.id === previous?.id))) {
      view.error = target ? "提交结果未确认，请刷新核对。" : "节点信息不完整，无法确认状态。";
      return;
    }
    if (!target && previous?.status === "pending"
        && (next.switch?.id !== previous.id || next.switch?.url !== previous.url)) {
      view.error = "切换记录已变化，原请求结果未确认。";
      view.data = null;
      view.deadline = 0;
      return;
    }
    view.data = next;
    if (next.switch?.status === "pending") {
      if (!view.deadline) view.deadline = Date.now() + 130000;
    } else {
      view.deadline = 0;
      if (target || previous?.status === "pending") void refreshAll(true);
    }
  } catch (error) {
    if (!controllerNodeSessionActive(view)) return;
    if (error.status === 409) view.error = "设备状态冲突，可能已有节点切换、更新或其他任务正在进行。";
    else if (error.status === 403) view.error = "当前账号没有切换权限。";
    else if (error.status === 422) view.error = "节点或设备不符合切换条件。";
    else view.error = target ? "提交结果未确认，请先刷新核对，避免重复下发。" : "读取节点状态失败。";
  } finally {
    if (controllerNodeSessionActive(view)) {
      view.sending = view.busy = false;
      if (view.data?.switch?.status === "pending") {
        if (Date.now() < view.deadline) view.timer = window.setTimeout(() => requestControllerNode(view), 3000);
        else view.error = "暂未确认设备回连，请稍后刷新状态。";
      }
      renderControllerNode(view);
      // Opening or refreshing the dialog only reads the last record. A new
      // measurement still requires an explicit click from the administrator.
      if (!target && !view.error) measureControllerLatency(view, true);
    }
  }
}

function openControllerNodeDialog() {
  const agent = state.selectedAgent;
  if (!agent?.id || !state.token || state.controllerNodeView?.dialog.open) return;
  const dialog = document.createElement("dialog");
  dialog.id = "controllerNodeDialog";
  dialog.className = "modal";
  dialog.setAttribute("aria-labelledby", "controllerNodeTitle");
  dialog.innerHTML = `<section class="modal-card">
    <div class="modal-head"><div><h2 id="controllerNodeTitle">控制端节点</h2><p>${escapeHtml(agent.name)} · ${escapeHtml(agent.id)}</p></div>
      <button class="icon-button" type="button" data-node-close aria-label="关闭节点设置">×</button></div>
    <div class="node-status-bar">
      <strong class="node-switch-current"></strong>
      <button type="button" class="btn btn-secondary" data-node-latency aria-describedby="nodeLatencyNote" disabled>检测延迟</button>
    </div>
    <p class="node-latency-note" id="nodeLatencyNote" role="status"></p>
    <p class="node-switch-status" role="status" hidden></p>
    <div class="node-switch-options" role="radiogroup" aria-label="可用节点" aria-describedby="controllerNodeNote" hidden></div>
    <p class="node-switch-note" id="controllerNodeNote"></p>
    <div class="modal-actions"><button type="button" class="btn btn-secondary" data-node-refresh>刷新状态</button>
      <button type="button" class="btn btn-primary" data-node-submit disabled hidden>确认切换</button></div>
  </section>`;
  const view = {
    dialog, agentId: agent.id, authEpoch: state.authEpoch, token: state.token, abort: new AbortController(),
    data: null, target: "", observed: agent.controller_node, status: agent.status, support: controllerNodeSupport(agent),
    sync() {
      if (!controllerNodeSessionActive(view)) return;
      const updated = state.selectedAgent;
      const support = controllerNodeSupport(updated);
      const changed = view.observed !== updated.controller_node || view.status !== updated.status || view.support !== support;
      view.observed = updated.controller_node;
      view.status = updated.status;
      view.support = support;
      // A later heartbeat from the original node may report a rollback
      // after the controller already saw the target's first heartbeat.
      if (changed && !view.busy && view.data?.switch?.status !== "pending") void requestControllerNode(view);
      else renderControllerNode(view);
    },
  };
  state.controllerNodeView = view;
  dialog.addEventListener("close", () => {
    window.clearTimeout(view.timer);
    discardControllerLatency(view);
    view.abort.abort();
    dialog.remove();
    if (state.controllerNodeView === view) {
      state.controllerNodeView = null;
      if (state.selectedAgent?.id === agent.id) $("#openControllerNode")?.focus({preventScroll: true});
    }
  }, {once:true});
  $("[data-node-close]", dialog).addEventListener("click", () => dialog.close());
  $("[data-node-latency]", dialog).addEventListener("click", () => measureControllerLatency(view));
  $("[data-node-refresh]", dialog).addEventListener("click", () => requestControllerNode(view));
  $("[data-node-submit]", dialog).addEventListener("click", () => {
    if (view.target) void requestControllerNode(view, view.target);
  });
  dialog.addEventListener("change", event => {
    if (event.target.name !== "controllerNodeTarget" || event.target.disabled) return;
    view.target = event.target.value;
    renderControllerNode(view);
  });
  document.body.append(dialog);
  dialog.showModal();
  void requestControllerNode(view);
}

function controllerNodeBatchBlocker(agent, entry, target) {
  if (!agent || agent.name !== entry.name) return "设备信息已变化，请重新打开窗口。";
  const blocked = controllerNodeBlocker(agent, entry.snapshot, target);
  if (blocked) return blocked;
  if (!entry.snapshot) return "未能读取节点，请重新打开窗口。";
  if (entry.snapshot.current === target) return "已在目标节点";
  if (target && !entry.snapshot.nodes.includes(target)) return "此设备不支持该节点";
  if (entry.measuring) return "正在检测节点延迟";
  return "";
}

// Limit in-flight requests without waiting for a device heartbeat in a worker.
async function controllerNodeBatchEach(entries, active, operation) {
  let cursor = 0;
  async function worker() {
    while (active() && cursor < entries.length) await operation(entries[cursor++]);
  }
  await Promise.all(Array.from({length: Math.min(4, entries.length)}, worker));
}

function controllerNodeBatchOutcome(entry, snapshot, target) {
  const job = snapshot?.switch;
  if (!job || job.url !== target || job.id === entry.snapshot.switch?.id || (entry.jobId && job.id !== entry.jobId)) {
    return {kind: "unknown", text: "未确认 · 任务记录不匹配，请在设备概览核对。"};
  }
  if (job.status === "pending") return {kind: "waiting", text: "等待目标节点心跳", jobId: job.id};
  const result = controllerNodeResult(snapshot);
  if (result.kind === "success") return {kind: "accepted", text: "已切换 · 目标节点心跳已确认"};
  return {kind: job.status === "failed" ? "failed" : "unknown", text: (job.status === "failed" ? "切换失败" : "未确认") + " · " + result.text};
}

async function openControllerNodeBatchDialog() {
  const dialog = $("#controllerNodeBatchDialog");
  if (!state.token || state.user?.role !== "admin" || dialog.open) return;
  const form = $("#controllerNodeBatchForm");
  const selector = $("#controllerNodeBatchTarget");
  const list = $("#controllerNodeBatchAgents");
  const results = $("#controllerNodeBatchResults");
  const count = $("#controllerNodeBatchSelectedCount");
  const hint = $("#controllerNodeBatchHint");
  const submit = $("#controllerNodeBatchSubmitButton");
  const heading = $("#controllerNodeBatchHeading");
  const token = state.token, epoch = state.authEpoch;
  const abort = new AbortController();
  const {signal} = abort;
  const active = () => !signal.aborted && dialog.open && state.controllerNodeBatch === view
    && state.user?.role === "admin" && state.token === token && state.authEpoch === epoch;
  const entries = [...filteredAgents()].sort((a,b) => a.name.localeCompare(b.name, "zh-CN"))
    .map(agent => ({id: agent.id, name: agent.name, path: "/api/agents/" + encodeURIComponent(agent.id) + "/controller-node"}));
  const view = {sync: null};
  state.controllerNodeBatch = view;
  let sent = false, timer;
  const read = path => api(path, {signal, cache: "no-store", redirect: "error", timeoutMs: 10000});
  const devices = () => new Map(filteredAgents().map(agent => [agent.id, agent]));
  const chosen = () => entries.filter(row => row.input.checked && !row.input.disabled);
  const summary = () => {
    const total = chosen().length;
    count.textContent = `已选择 ${total} 台`;
    submit.disabled = !total || !selector.value || sent;
  };
  function sync(reset = false) {
    if (!active() || sent) return;
    const current = devices();
    for (const row of entries) {
      const agent = current.get(row.id);
      const reason = controllerNodeBatchBlocker(agent, row, selector.value);
      row.input.disabled = !selector.value || Boolean(reason);
      if (reset || row.input.disabled) row.input.checked = false;
      row.input.closest("label").classList.toggle("is-disabled", Boolean(reason));
      row.detail.textContent = [agent?.controller_node || "节点未知", "Agent " + (agent?.agent_version || "未知"), reason].filter(Boolean).join(" · ");
    }
    summary();
  }

  form.reset();
  heading.textContent = "选择设备";
  selector.replaceChildren(new Option("正在读取节点…", ""));
  selector.disabled = submit.disabled = true;
  submit.classList.remove("hidden");
  list.classList.remove("hidden");
  results.classList.add("hidden");
  results.replaceChildren();
  count.textContent = "已选择 0 台";
  hint.textContent = "仅显示当前筛选范围内的设备。先选择目标节点，再勾选设备。";
  list.innerHTML = entries.length ? entries.map(row => `<label class="batch-choice">
    <input type="checkbox" data-node-batch-agent="${escapeHtml(row.id)}" value="${escapeHtml(row.id)}" disabled>
    <span><strong>${escapeHtml(row.name)}</strong><small>正在核对节点…</small></span></label>`).join("")
    : '<div class="batch-choice-empty">当前筛选范围内没有设备。</div>';
  $$("[data-node-batch-agent]", list).forEach((input, i) => {
    entries[i].input = input;
    entries[i].detail = $("small", input.closest("label"));
  });
  dialog.addEventListener("close", () => {
    abort.abort();
    window.clearTimeout(timer);
    if (state.controllerNodeBatch === view) state.controllerNodeBatch = null;
  }, {once:true});
  dialog.showModal();
  const initial = devices();
  await controllerNodeBatchEach(entries, active, async row => {
    const agent = initial.get(row.id);
    if (controllerNodeBlocker(agent)) return;
    try {
      const snapshot = controllerNodeSnapshot(await read(row.path));
      if (!active() || !snapshot) return;
      if (agent.capabilities.includes("controller_node.latency.v1") && !controllerNodeBlocker(agent, snapshot)) {
        const latency = await read(row.path + "/latency");
        row.measuring = latency?.status === "pending";
      }
      row.snapshot = snapshot;
    } catch { /* An unreadable device is ineligible, never an implicit target. */ }
  });
  if (!active()) return;
  const nodes = [...new Set(entries.flatMap(row => row.snapshot?.nodes || []))];
  selector.replaceChildren(new Option(nodes.length ? "请选择目标节点" : "暂无可用节点", ""),
    ...nodes.map(url => new Option(url.slice(8), url)));
  selector.disabled = !nodes.length;
  view.sync = sync;
  selector.addEventListener("change", () => sync(true), {signal});
  list.addEventListener("change", summary, {signal});
  sync();

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const target = selector.value;
    if (!active() || sent || !nodes.includes(target)) return;
    const selected = chosen();
    sync();
    if (!selected.length || selected.some(row => row.input.disabled)) return;
    const names = selected.map(row => row.name + "（" + row.id + "）").join("\n");
    if (!window.confirm(`确认将以下 ${selected.length} 台设备切换到 ${target}？\n\n${names}\n\n设备会先验证目标节点，切换失败时自动退回原节点。`)) return;
    if (!active() || sent || target !== selector.value) return;
    sent = true;
    selector.disabled = submit.disabled = true;
    submit.classList.add("hidden");
    list.classList.add("hidden");
    results.classList.remove("hidden");
    heading.textContent = "切换结果";
    hint.textContent = "关闭窗口会停止后续提交。已提交的切换仍会继续，可在设备概览查看。";
    results.innerHTML = selected.map(row => `<div class="batch-result waiting"><span>…</span><div>
      <strong>${escapeHtml(row.name)}</strong><small>${escapeHtml(row.snapshot.current.slice(8))} → ${escapeHtml(target.slice(8))}</small>
      <p>等待提交</p></div></div>`).join("");
    selected.forEach((row, i) => { row.result = results.children[i]; });
    function update(row, outcome) {
      if (!active()) return;
      row.jobId = outcome.jobId;
      row.kind = outcome.kind;
      row.result.className = "batch-result " + (["accepted", "waiting"].includes(row.kind) ? row.kind : "rejected");
      $("span", row.result).textContent = row.kind === "waiting" ? "…" : row.kind === "accepted" ? "✓" : "×";
      $("p", row.result).textContent = outcome.text;
    }
    await controllerNodeBatchEach(selected, active, async row => {
      const reason = controllerNodeBatchBlocker(devices().get(row.id), row, target);
      if (reason) return update(row, {kind: "rejected", text: "未提交 · " + reason});
      try {
        const reply = await api(row.path, {method: "POST", body: {url: target}, signal, redirect: "error", timeoutMs: 12000});
        row.deadline = Date.now() + 130000;
        update(row, controllerNodeBatchOutcome(row, controllerNodeSnapshot(reply), target));
      } catch (err) {
        const reason = {
          403: "当前账号没有切换权限。", 404: "未找到该设备。", 409: "设备状态已改变或存在冲突任务，请核对设备概览。",
          422: "设备或目标节点不符合切换条件。", 429: "请求过于频繁，请稍后再试。",
        }[err.status];
        update(row, reason ? {kind: "rejected", text: "未提交 · " + reason}
          : {kind: "unknown", text: "未确认 · 请查看设备节点状态，勿重复提交。"});
      }
    });
    function progress() {
      if (!active()) return;
      const pending = selected.filter(row => row.jobId);
      const labels = {accepted: "已切换", waiting: "等待", failed: "切换失败", rejected: "未提交", unknown: "未确认"};
      count.textContent = Object.entries(labels).map(([kind, label]) => {
        const total = selected.filter(row => row.kind === kind).length;
        return total ? `${label} ${total} 台` : "";
      }).filter(Boolean).join(" · ");
      hint.textContent = pending.length ? "正在等待设备心跳。关闭窗口不会取消已提交的切换。" : "仅在收到目标节点心跳后标记为已切换。";
      if (!pending.length) { void refreshAll(true); return; }
      timer = window.setTimeout(async () => {
        await controllerNodeBatchEach(pending, active, async row => {
          const timeout = {kind: "unknown", text: "未确认 · 等待超时，请查看设备概览。"};
          if (Date.now() >= row.deadline) return update(row, timeout);
          try {
            update(row, controllerNodeBatchOutcome(row, controllerNodeSnapshot(await read(row.path)), target));
          } catch (err) {
            // Retry only status reads. Never resubmit after a lost response.
            if (Date.now() >= row.deadline || (err.status && err.status < 500)) update(row, {kind:"unknown", text:"未确认 · 无法读取切换状态。"});
          }
        });
        progress();
      }, 3000);
    }
    progress();
  }, {signal});
}

function gpuTextValue(value, fallback = "未知") {
  const text = typeof value === "string" ? value.trim() : "";
  return text && !/[\u0000-\u001f\u007f]/.test(text) ? text : fallback;
}

function gpuNumberValue(value) {
  if (!["number", "string"].includes(typeof value) || typeof value === "string" && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function gpuMemoryLabel(gpu) {
  const total = gpuNumberValue(gpu?.memory_total_mib);
  const used = gpuNumberValue(gpu?.memory_used_mib);
  const reportedPercent = gpuNumberValue(gpu?.memory_percent);
  const percent = reportedPercent ?? (total > 0 && used !== null && used >= 0 ? used / total * 100 : null);
  if (total !== null || used !== null) {
    return `${metric(used, "")} / ${metric(total, "")} MiB${percent === null ? "" : ` · ${metric(percent)}`}`;
  }
  return percent === null ? "—" : metric(percent);
}

function gpuPowerLimitsLabel(gpu) {
  const values = [gpu?.power_min_limit_w, gpu?.power_default_limit_w, gpu?.power_max_limit_w]
    .map(gpuNumberValue);
  return values.some((value) => value !== null)
    ? `${values.map((value) => metric(value, "")).join(" / ")} W` : "未上报";
}

function gpuNormalizedModel(name) {
  return gpuTextValue(name, "")
    .toLowerCase()
    .replace(/\b(?:nvidia|geforce)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function gpuMemoryIdentityParts(gpu) {
  const reportedVendor = gpuTextValue(gpu?.memory_vendor, "");
  const reportedType = gpuTextValue(gpu?.memory_type, "");
  if (reportedVendor && reportedType) return [reportedVendor, reportedType];
  if (reportedVendor) return [reportedVendor];
  if (reportedType) return [`${reportedType}（颗粒厂商未上报）`];

  // Explicit collection metadata is authoritative even when no value was
  // obtained. Older reports can still use the published model specification.
  if (gpuTextValue(gpu?.memory_identity_source, "")
      || gpuTextValue(gpu?.memory_identity_status, "")
      || gpuTextValue(gpu?.memory_identity_unavailable_reason, "")) {
    return ["显存颗粒未上报"];
  }

  const model = gpuNormalizedModel(gpu?.name);
  const memoryType = gpuModelMemoryTypes[model];
  return memoryType ? [`${memoryType}（颗粒厂商未上报）`] : ["显存颗粒未上报"];
}

function gpuMemoryIdentityProvenance(gpu) {
  const source = gpuTextValue(gpu?.memory_identity_source, "");
  const status = gpuTextValue(gpu?.memory_identity_status, "");
  const sources = {
    nvapi: "NVAPI 驱动上报", nvml_private: "NVML 驱动查询",
    verified_vbios: "既有 VBIOS 对应记录", product_spec: "型号规格",
  };
  const statuses = {complete: "完整", partial: "部分", unavailable: "未取得"};
  return [
    source ? `显存来源：${Object.hasOwn(sources, source) ? sources[source] : source}` : "",
    status ? `采集状态：${Object.hasOwn(statuses, status) ? statuses[status] : status}` : "",
  ].filter(Boolean).join(" · ");
}

function gpuBoardLabel(gpu) {
  // The Agent and this offline asset share one generated PCI registry.
  // A registered subsystem vendor ID also resolves for older online Agents.
  const registry = globalThis.RigPilotPciIdentity;
  const boardId = registry?.normalizeId(gpu?.board_vendor_id)
    || gpuTextValue(gpu?.board_vendor_id, "").toLowerCase();
  const board = registry
    ? registry.boardVendorLabel(gpu?.board_vendor_id, gpu?.board_vendor)
    : gpuTextValue(gpu?.board_vendor, "");
  return gpuTextValue(
    board,
    boardId ? `未知品牌 (ID ${boardId.toUpperCase()})` : "品牌未上报",
  );
}

function gpuMiningHashrateMarkup(agent, gpu) {
  const snapshot = gpuMiningHashrateSnapshot(agent, gpu);
  if (!snapshot.active) return "";
  if (snapshot.readings.length) {
    const rows = snapshot.readings.map((reading) => (
      `<span class="gpu-mining-hashrate-row"><small>${escapeHtml(reading.identity)}</small>`
      + `<strong>${escapeHtml(reading.amount)}</strong></span>`
    )).join("");
    return `<div class="gpu-mining-hashrate"><b>挖矿算力</b><div>${rows}</div></div>`;
  }
  const unavailableLabels = {
    not_applicable: "XMRig 当前仅上报 CPU 总算力，不提供逐卡 GPU 算力",
    api_unavailable: "矿工本地 API 暂无响应，逐卡算力暂不可用",
    identity_unmatched: "矿工显卡身份与 NVML 未匹配，已拒绝显示可能错卡的算力",
    not_reported: "矿工 API 当前未返回逐卡算力（启动中或该算法未提供）",
  };
  const reason = miningStatusUsesHiveos(snapshot.status)
    ? "尚无可核验的逐卡对应关系；总算力保留，逐卡算力与能效暂不推算"
    : unavailableLabels[snapshot.status.gpu_hashrate_status];
  return reason
    ? `<div class="gpu-mining-hashrate-unavailable">${escapeHtml(reason)}</div>`
    : "";
}


function gpuOcButtonMarkup(agent, gpu, canOperate) {
  const index = gpuMetricIndex(gpu);
  // Read-only users and cards without an editable OC form keep a history link.
  const history = () => agent.oc_manager && ocReading(agent, gpu)
    ? `<button type="button" class="text-button oc-history-link" aria-haspopup="dialog" data-oc-report="${escapeHtml(gpuMetricUuid(gpu))}" data-oc-index="${index}">OC 记录</button>`
    : "";
  if (!canOperate || index === null || !gpuMetricIsNvidia(gpu) || !gpuMetricUuid(gpu)
      || !gpuOcCapabilities(gpu).length || gpu.driver_available === false) return history();
  if (agent.flight_gpu_oc_uuids?.includes(gpuMetricUuid(gpu))) {
    return '<button class="btn btn-secondary btn-small" type="button" disabled title="请在当前飞行表中调整这张卡的参数">飞行表管理 OC</button>' + history();
  }
  const online = agent.status === "online";
  const maintenanceReason = deviceRuntimePreparationReason(agent);
  const supportsSafePerGpuOc = agentVersionAtLeast(agent.agent_version, [0, 6, 16]);
  return `<button class="btn btn-secondary btn-small" type="button" data-gpu-uuid="${escapeHtml(gpuMetricUuid(gpu))}" data-device-gpu-oc="${index}"${online && supportsSafePerGpuOc && !maintenanceReason ? "" : ` disabled title="${escapeHtml(maintenanceReason || (online ? "逐卡累计 OC 需要 Agent 0.6.16 或更高版本" : "设备离线时不能下发 OC"))}"`}>OC 设置</button>` + (online && supportsSafePerGpuOc && !maintenanceReason ? "" : history());
}

function gpuMissingDesiredOcMarkup(agent, canOperate) {
  const entries = gpuMissingDesiredOcEntries(agent);
  if (!entries.length) return "";
  const supportsSafePerGpuOc = agentVersionAtLeast(agent.agent_version, [0, 6, 16]);
  const canForget = canOperate && agent.status === "online" && supportsSafePerGpuOc;
  const disabledReason = agent.status !== "online"
    ? "设备离线时不能确认 GPU 已缺席"
    : "删除缺席记录需要 Agent 0.6.16 或更高版本";
  return `<section class="drawer-section device-detail-gpu-missing"><div class="drawer-section-head"><div><h4>已缺席 OC 记录</h4><small>仅按 GPU UUID 判断；双确认后只删除控制端记录，不下发硬件恢复任务</small></div></div>${entries.map((entry) => {
    const uuid = gpuMetricUuid({ uuid: entry?.gpu_uuid });
    const index = Number(entry?.setting?.index);
    const name = String(entry?.name || `GPU ${Number.isInteger(index) ? index : "—"}`);
    const summary = gpuOcParameterSummary(entry?.setting || {});
    const action = canOperate
      ? `<button class="btn btn-secondary btn-small danger-text" type="button" data-forget-missing-gpu-oc="${escapeHtml(uuid)}"${canForget ? "" : ` disabled title="${escapeHtml(disabledReason)}"`}>删除缺席记录</button>`
      : "";
    return `<div class="gpu-card"><div class="gpu-card-head"><strong>${escapeHtml(name)}</strong><div class="gpu-card-actions">${action}</div></div><div class="gpu-stats"><span>原 Index ${Number.isInteger(index) ? index : "—"}</span><span>${escapeHtml(summary || "已保存 NVML OC 参数")}</span></div><div class="gpu-hardware"><span title="${escapeHtml(uuid)}">UUID ${escapeHtml(uuid)}</span></div></div>`;
  }).join("")}</section>`;
}

// A policy is an explicit whole object. A missing policy preserves each GPU's
// saved options. In particular a batch edit never copies the first card's policy.
function supportsOcManager(agent) {
  return Array.isArray(agent?.capabilities) && agent.capabilities.includes("gpu_oc.manager.v1");
}

function canManageOc(agent) {
  return supportsOcManager(agent) && ["admin", "operator"].includes(state.user?.role);
}

function ocPolicySummary(policy) {
  const tags = [];
  if (policy?.delay_seconds) tags.push(`正偏移延迟 ${policy.delay_seconds} 秒`);
  if (policy?.wait_for_load) tags.push("等待负载");
  if (policy?.recover_power) tags.push("限额失效时尝试恢复一次");
  if (policy?.fan) {
    const fan = policy.fan;
    tags.push(`温控 ${fan.target_c}°C${fan.memory_target_c == null ? "" : ` / 显存 ${fan.memory_target_c}°C`} · 风扇 ${fan.min_percent}–${fan.max_percent}%`);
  }
  return tags.join(" · ") || "未启用自动策略";
}

function ocPolicyField(root, key) {
  return $(`[data-oc-policy="${key}"]`, root);
}

function mountOcPolicy(root, policy, {batch = false, fanAvailable = true} = {}) {
  const delay = policy?.delay_seconds || 0;
  const fan = policy?.fan;
  const choice = (key, checked, label, note = "") => `<label class="oc-switch">
    <input type="checkbox" data-oc-policy="${key}"${checked ? " checked" : ""}>
    <span>${label}${note ? `<small>${note}</small>` : ""}</span></label>`;
  const field = (key, label, value, min, max, required = true) => `<label>${label}
    <input type="number" inputmode="numeric" data-oc-policy="${key}" min="${min}" max="${max}" step="1" value="${escapeHtml(value)}" placeholder="${min}–${max}"${required ? " required" : ""}></label>`;
  root.innerHTML = `<details${fan || delay || policy?.wait_for_load || policy?.recover_power ? " open" : ""}>
    <summary>运行策略<small data-oc-policy-caption></small></summary>
    ${batch ? choice("edit", false, "统一覆盖所选卡的运行策略", "关闭时逐卡保留原有策略。") : ""}
    <fieldset data-oc-policy-group>
      ${choice("delay", Boolean(delay), "延迟应用正偏移", "先设置限额和锁频，再应用正核心与正显存偏移。")}
      <fieldset data-oc-delay-fields>${field("seconds", "延迟秒数", delay || 30, 10, 300)}</fieldset>
      ${choice("wait", policy?.wait_for_load, "等待负载建立")}
      ${choice("recover", policy?.recover_power, "尝试恢复功耗上限", "限额丢失且通过安全检查时仅恢复一次，不会重新增加偏移。")}
      ${choice("auto", Boolean(fan), "自动温控风扇", fanAvailable ? "使用自动温控前请清空固定风扇转速。" : "此卡未确认风扇控制能力。")}
      <fieldset data-oc-fan-fields class="oc-inputs">
        ${field("core", "核心目标（°C）", fan?.target_c ?? "", 40, 85)}
        ${field("memory", "显存目标（°C，选填）", fan?.memory_target_c ?? "", 50, 100, false)}
        ${field("min", "最低转速（%）", fan?.min_percent ?? "", 30, 100)}
        ${field("max", "最高转速（%）", fan?.max_percent ?? "", 30, 100)}
      </fieldset>
    </fieldset></details>`;
  const control = (key) => ocPolicyField(root, key);
  if (!fanAvailable && !fan) control("auto").disabled = true;
  const toggle = (selector, enabled) => {
    const fields = $(selector, root);
    fields.disabled = !enabled;
    fields.classList.toggle("hidden", !enabled);
  };
  const sync = () => {
    const editing = !batch || control("edit").checked;
    toggle("[data-oc-policy-group]", editing);
    toggle("[data-oc-delay-fields]", control("delay").checked);
    toggle("[data-oc-fan-fields]", control("auto").checked);
    const count = ["delay", "wait", "recover", "auto"].filter((key) => control(key).checked).length;
    $("[data-oc-policy-caption]", root).textContent = !editing ? "保留各卡设置" : count ? `已选 ${count} 项` : "全部关闭";
  };
  root.onchange = sync;
  root.querySelector("details").addEventListener("invalid", (event) => { event.currentTarget.open = true; }, true);
  sync();
}

function readOcPolicy(root, setting, targets = []) {
  const control = (key) => ocPolicyField(root, key);
  if (control("edit")?.checked === false) return undefined;
  const integer = (key) => {
    const input = control(key);
    if (input.validity?.badInput) throw new Error("运行策略需要填写有效整数。");
    if (!input.required && !input.value.trim()) return null;
    const value = Number(input.value);
    if (!Number.isInteger(value) || value < Number(input.min) || value > Number(input.max)) {
      throw new Error(`运行策略中的数值应为 ${input.min}–${input.max} 范围内的整数。`);
    }
    return value;
  };
  const policy = {
    delay_seconds: control("delay").checked ? integer("seconds") : 0,
    wait_for_load: control("wait").checked,
    recover_power: control("recover").checked,
    fan: null,
  };
  const effective = targets.length ? targets.map(({saved}) => ({ ...saved, ...setting })) : [setting];
  if (policy.recover_power && effective.some((row) => !(row.power_limit_w > 0))) {
    throw new Error("启用限额恢复前，请为每张目标卡设置功耗上限。");
  }
  if (control("auto").checked) {
    if (effective.some((row) => row.fan_percent != null)) {
      throw new Error("自动温控与固定转速互斥。请清空风扇转速，批量修改时可勾选恢复此项默认。");
    }
    const fan = {
      target_c: integer("core"), memory_target_c: integer("memory"),
      min_percent: integer("min"), max_percent: integer("max"),
    };
    if (fan.min_percent > fan.max_percent) throw new Error("最低转速不能高于最高转速。");
    if (targets.some(({gpu}) => !gpuOcCapabilities(gpu).includes("fan_percent")
        || fan.min_percent < (gpuNumberValue(gpu.fan_min_percent) ?? 30)
        || fan.max_percent > (gpuNumberValue(gpu.fan_max_percent) ?? 100))) {
      throw new Error("所选显卡不支持此风扇范围，请核对驱动上报的能力。");
    }
    policy.fan = fan;
  }
  return policy;
}

function ocPolicyRequest(agent, target, setting, selected, batch = false) {
  if (!canManageOc(agent)) throw new Error("设备能力或权限已变化，请重新打开设置。");
  const targets = selected.map(({uuid, index}) => {
    const gpu = agent.metrics.gpus.find((item) => gpuMetricUuid(item) === uuid && gpuMetricIndex(item) === index);
    if (!gpu || agent.flight_gpu_oc_uuids?.includes(uuid)) throw new Error("显卡身份或 OC 控制权已变化，请重新选择。");
    return {gpu, saved: gpuDesiredOcEntry(agent, gpu)?.setting};
  });
  const policy = readOcPolicy($(batch ? "#ocBatchPolicy" : "#ocSinglePolicy"), setting, targets);
  if (policy === undefined && setting.fan_percent != null
      && targets.some(({gpu}) => gpuDesiredOcEntry(agent, gpu)?.policy?.fan)) {
    throw new Error("已有显卡正在自动温控，请先关闭温控或统一覆盖运行策略。");
  }
  if (!batch && JSON.stringify(target.originalPolicy ?? null) !== JSON.stringify(gpuDesiredOcEntry(agent, targets[0].gpu)?.policy ?? null)) {
    throw new Error("本卡的运行策略已变化，请关闭后重新载入。");
  }
  return policy;
}

// Only display readings belonging to this device and the same physical card.
// The API has already checked intent freshness. Recheck sample age here too,
// since the tab can stay open after its last successful refresh.
function ocReading(agent, gpu) {
  const uuid = gpuMetricUuid(gpu), index = gpuMetricIndex(gpu);
  if (!supportsOcManager(agent) || !gpuMetricIsNvidia(gpu) || !uuid || index == null) return null;
  const data = agent.oc_manager;
  const rows = data?.version === 1 && Array.isArray(data.rows)
    ? data.rows.filter((row) => row?.gpu_uuid === uuid) : [];
  const row = rows.length === 1 && rows[0].index === index ? rows[0] : null;
  const saved = gpuDesiredOcEntry(agent, gpu);
  if (!row && !saved) return null;
  const age = Date.now() - Date.parse(row?.observed_at);
  const fresh = row?.stale === false && age >= -5000 && age <= 45000
    && overviewFreshOnlineAgent(agent) && gpu.driver_available !== false;
  const statuses = {
    written: ["已写入", "pending"], waiting: ["等待生效", "pending"],
    observing: ["验证中", "pending"], verified: ["持续生效", "good"],
    drift: ["参数偏离", "warn"], reset: ["驱动复位", "warn"],
    blocked: ["保护中", "warn"], failed: ["应用失败", "warn"],
    unknown: ["待确认", "unknown"],
  };
  const status = !row ? ["已保存", "unknown"] : row.hold ? ["保护中", "warn"] : !fresh ? ["读数已过期", "unknown"]
    : Object.hasOwn(statuses, row.status) ? statuses[row.status] : statuses.unknown;
  return {uuid, index, row, fresh, status, desired: fresh ? row.desired || {} : saved?.setting || {},
    observed: fresh ? row.observed || {} : {}};
}

function ocSourceText(source) {
  const labels = {device: "单卡设置", flight: "飞行表模板", algorithm: "条件模板",
    default: "默认模板", srbminer: "SRBMiner 参数"};
  return Object.hasOwn(labels, source) ? labels[source] : "来源待确认";
}

function ocNumber(value, unit, signed = false) {
  const number = gpuNumberValue(value);
  if (number == null) return "—";
  return (signed && number > 0 ? "+" : "") + Number(number.toFixed(2)) + unit;
}

function ocPowerMarkup(reading) {
  const {observed, desired} = reading;
  const fields = [
    ["目标", desired.power_limit_w], ["驱动上限", observed.power_limit_w],
    ["执行上限", observed.enforced_power_limit_w], ["实际功耗", observed.power_w],
  ];
  return `<span class="oc-power">${fields.map(([label, value], index) => {
    const over = (index === 1 || index === 2) && desired.power_limit_w > 0
      && gpuNumberValue(value) > Number(desired.power_limit_w) + 0.01;
    return `<span><small>${label}</small><b${over ? ' class="oc-limit-over"' : ""}>${ocNumber(value, " W")}</b></span>`;
  }).join("")}</span>`;
}

function ocStatusMarkup(reading) {
  const [label, tone] = reading.status;
  return `<span class="oc-state oc-state-${tone}">${label}</span>`;
}

function expireOcReadings(agent) {
  // A report opened from settings must also age out when a refresh fails.
  const view = state.ocReport;
  if (view && view.agentId === agent.id && !currentOcReport(view)?.reading.fresh) renderOcReport();
}

function ocEventText(code) {
  const labels = {
    written: "参数已写入", verified: "通过持续验证",
    delay_started: "开始等待正偏移", delay_cancelled: "已取消延迟任务", delay_timeout: "等待超时",
    offset_applied: "正偏移已应用", power_lost: "功耗上限失效", power_restored: "功耗上限已恢复",
    recovery_failed: "恢复失败", drift: "参数偏离", nvidia_tdr: "NVIDIA 驱动超时复位",
    unattributed_reset: "检测到复位，暂无法定位显卡", xid_79: "GPU 总线连接中断（Xid 79）",
    gpu_lost: "无法访问显卡", reset_required: "显卡需要复位", identity_changed: "显卡身份变化",
    index_remapped: "已按显卡 UUID 更新编号",
    fan_released: "风扇控制已交还驱动", fan_failed: "风扇控制失败", sensor_missing: "缺少传感器读数",
  };
  return Object.hasOwn(labels, code) ? labels[code] : String(code || "未知事件");
}

function ocReportMarkup(reading) {
  const {desired, observed, row, fresh} = reading;
  const stable = row?.stable;
  const events = Array.isArray(row?.events) ? row.events.filter((event) => event?.at && event?.code)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 16) : [];
  const measures = [
    ["核心偏移", "core_clock_offset_mhz", "core_clock_offset_mhz", " MHz", true],
    ["核心频率", "core_clock_lock_mhz", "graphics_clock_mhz", " MHz"],
    ["显存偏移", "memory_clock_offset_mhz", "memory_clock_offset_mhz", " MHz", true],
    ["显存频率", "memory_clock_lock_mhz", "memory_clock_mhz", " MHz"],
    ["风扇转速", "fan_percent", "fan_percent", "%"],
  ];
  const context = [stable?.algorithm, stable?.driver_version ? `驱动 ${stable.driver_version}` : "",
    stable?.seconds > 0 ? `持续 ${formatUptime(stable.seconds)}` : "",
    stable?.avg_power_w != null ? `平均功耗 ${ocNumber(stable.avg_power_w, " W")}` : "",
    stable?.avg_hashrate != null ? `平均算力 ${formatHashrate(stable.avg_hashrate)}` : "",
  ].filter(Boolean).join(" · ");
  return `<section class="oc-snapshot">
    <div class="oc-line">${ocStatusMarkup(reading)}
      <small>${row ? escapeHtml(ocSourceText(row.source)) + " · " + escapeHtml(formatTime(row.observed_at, false)) : "等待首次回读"}</small></div>
    ${ocPowerMarkup(reading)}
    ${row?.hold ? '<p class="oc-warning">已暂停自动应用。请先排查异常，再决定是否重新设置本卡。</p>' : ""}
    ${fresh && row.pending_fields?.length ? '<p class="oc-note">正偏移正在等待应用，当前读数可能与目标不同。</p>' : ""}
    ${fresh ? "" : '<p class="oc-note">当前没有可信的新读数。仅显示已保存目标和历史记录。</p>'}
    <div class="oc-comparison">
      <span>参数</span><span>目标</span><span>实测</span>
      ${measures.map(([name, key, observedKey, unit, signed]) =>
        `<span>${name}</span><b>${ocNumber(desired[key], unit, signed)}</b><b>${ocNumber(observed[observedKey], unit, signed)}</b>`
      ).join("")}
    </div>
    <div class="oc-thermal"><span>核心 ${ocNumber(observed.temperature_c, "°C")}</span>
      <span>显存 ${ocNumber(observed.memory_temperature_c, "°C")}</span></div>
    ${fresh && row.policy ? `<p class="oc-note">${escapeHtml(ocPolicySummary(row.policy))}</p>` : ""}
    <p class="oc-note">实际时钟会随负载、温度与功耗保护变化。缺失的读数以「—」显示。</p>
  </section>
  <section><h3>上一次稳定配置</h3>
    ${stable?.setting ? `<div class="oc-saved"><b>${escapeHtml(gpuOcParameterSummary(stable.setting, true))}</b>
      <span>${escapeHtml(ocPolicySummary(stable.policy))}</span>
      <small>${escapeHtml([formatTime(stable.at, false), context].filter(Boolean).join(" · "))}</small></div>`
      : '<p class="oc-note">尚未记录通过持续验证的配置。</p>'}
  </section>
  <section><h3>最近事件</h3>
    ${events.length ? `<ol class="oc-timeline">${events.map((event) =>
      `<li><time>${escapeHtml(formatTime(event.at, false))}</time><span>${escapeHtml(ocEventText(event.code))}</span></li>`).join("")}</ol>`
      : '<p class="oc-note">暂无事件。</p>'}
  </section>`;
}

function currentOcReport(view) {
  if (!view || view !== state.ocReport || view.epoch !== state.authEpoch || state.selectedAgent?.id !== view.agentId) return null;
  const agent = state.agents.find((item) => item.id === view.agentId);
  const gpu = agent?.metrics?.gpus?.find((item) =>
    gpuMetricIndex(item) === view.index && gpuMetricUuid(item) === view.uuid);
  const reading = gpu && ocReading(agent, gpu);
  return reading ? {agent, gpu, reading} : null;
}

function canRestoreOc(current, mode) {
  if (!current || !["power", "stable"].includes(mode)) return false;
  const {agent, reading} = current;
  const {row, fresh, uuid, desired} = reading;
  if (!fresh || !canManageOc(agent) || deviceRuntimePreparationReason(agent)
      || agent.flight_gpu_oc_uuids?.includes(uuid) || row.source === "srbminer"
      || row.hold || !["verified", "drift"].includes(row.status)) return false;
  return mode === "power" ? row.can_restore_power === true && desired.power_limit_w > 0
    : row.can_restore_stable === true && !!gpuOcParameterSummary(row.stable?.setting || {});
}

// A read-only window over the same telemetry already rendered by this drawer.
// Keep the baseline fixed even if the Agent records a new stable configuration.
function ocWatchKey({agent, gpu, reading}) {
  const row = reading.row;
  return JSON.stringify([agent.id, reading.uuid, reading.index, row?.intent_id, row?.source,
    gpuOcFields.map((field) => row?.desired?.[field] ?? null), gpu.driver_version, agent.metrics?.boot_time,
    miningStatusForAgent(agent)?.flight_sheet_id]);
}

function ocWatchUnavailable(current) {
  if (!current) return "目标显卡已变化";
  const {agent, reading} = current;
  if (agent.status !== "online") return "设备已离线";
  if (!reading.fresh || !reading.row?.intent_id) return "等待新的显卡读数";
  if (reading.row.hold || !["verified", "observing", "drift"].includes(reading.row.status)) {
    return "请在参数已应用且不处于保护状态时开始";
  }
  return "";
}

function ocWatchSample(watch, current, now) {
  const unavailable = ocWatchUnavailable(current);
  if (unavailable) return unavailable;
  if (watch.key !== ocWatchKey(current)) return "显卡、配置或飞行表已变化";
  const {agent, gpu, reading} = current;
  const observedAt = Date.parse(reading.row.observed_at);
  if (observedAt < watch.last) return "采样时间倒退";
  if (observedAt > watch.started && observedAt > watch.last && observedAt <= watch.until && observedAt <= now) {
    watch.last = observedAt;
    watch.count++;
    if (reading.row.status === "drift") watch.drift++;
    const watts = gpuNumberValue(reading.observed.power_w);
    if (watts > 0) {
      watch.watts += watts;
      watch.powerCount++;
    }
    const {readings} = gpuMiningHashrateSnapshot(agent, gpu);
    const rate = readings.length === 1 && readings[0];
    if (rate && rate.observedAt > watch.lastRate && rate.observedAt <= now && rate.observedAt <= watch.until
        && Math.abs(observedAt - rate.observedAt) <= 10000) {
      const hps = hashrateToHps(rate.rawRate, rate.rawUnit);
      if (Number.isFinite(hps) && hps >= 0 && watts > 0) {
        watch.lastRate = rate.observedAt;
        watch.rates += hps;
        watch.rateCount++;
        watch.pairedWatts += watts;
      }
    }
  }
  if (now >= watch.until) return watch.count ? "观察结束" : "观察结束，未收到新样本";
  return "";
}

function ocWatchSummary(watch) {
  const cells = (power, rate, efficiency) => `<b>${ocNumber(power, " W")}</b><b>${formatHashrate(rate)}</b>
    <b>${efficiency == null ? "—" : formatHashrateEfficiency(efficiency)}</b>`;
  const avg = watch.powerCount ? watch.watts / watch.powerCount : null;
  const hps = watch.rateCount ? watch.rates / watch.rateCount : null;
  const stable = watch.stable || {};
  const limit = Math.max(0, Math.ceil((watch.until - Date.now()) / 1000));
  const stats = [watch.reason ? "" : `剩余 ${limit} 秒`, `${watch.count} 个样本`,
    `${watch.rateCount} 组算力与功耗`, `偏离 ${watch.drift} 次`].filter(Boolean);
  return `<p>${stats.join(" · ")}</p>
    <div class="oc-comparison"><span>指标</span><span>本次均值</span><span>上次稳定</span>
      <div><span>功耗</span><span>算力</span><span>能效</span></div>
      <div>${cells(avg, hps, watch.pairedWatts > 0 ? watch.rates / watch.pairedWatts : null)}</div>
      <div>${cells(stable.avg_power_w, stable.avg_hashrate,
        stable.avg_power_w > 0 && stable.avg_hashrate != null ? stable.avg_hashrate / stable.avg_power_w : null)}</div>
    </div><p class="oc-note">算力与能效仅统计同卡、单算法且时间相近的读数。短时观察无法保证长期稳定。</p>`;
}

function stopOcWatch(view, reason) {
  const watch = view?.watch;
  if (!watch || watch.reason) return;
  clearInterval(watch.timer);
  watch.timer = null;
  watch.reason = reason;
}

function syncOcWatch(view, current) {
  const watch = view.watch;
  if (watch && !watch.reason) {
    const reason = ocWatchSample(watch, current, Date.now());
    if (reason) stopOcWatch(view, reason);
  }
  const running = !!watch && !watch.reason;
  const unavailable = ocWatchUnavailable(current);
  $("#ocWatchDuration").disabled = running;
  $("#ocWatchToggle").disabled = !running && !!unavailable;
  $("#ocWatchToggle").textContent = running ? "结束观察" : watch ? "重新观察" : "开始观察";
  const note = watch?.reason || unavailable;
  if ($("#ocWatchNote").textContent !== note) $("#ocWatchNote").textContent = note;
  $("#ocWatchSummary").innerHTML = watch ? ocWatchSummary(watch) : "";
}

function toggleOcWatch() {
  const view = state.ocReport, current = currentOcReport(view);
  if (!current) return;
  if (view.watch && !view.watch.reason) {
    stopOcWatch(view, "已手动结束");
  } else if (!ocWatchUnavailable(current)) {
    const seconds = Number($("#ocWatchDuration").value);
    if (![60, 300, 900].includes(seconds)) return;
    const now = Date.now();
    view.watch = {
      key: ocWatchKey(current), stable: current.reading.row.stable, until: now + seconds * 1000,
      started: now, last: Date.parse(current.reading.row.observed_at), lastRate: now,
      count: 0, drift: 0, powerCount: 0, watts: 0, rates: 0, pairedWatts: 0, rateCount: 0,
    };
    view.watch.timer = setInterval(() => {
      if (view !== state.ocReport || !$("#ocReportDialog").open || document.hidden) {
        stopOcWatch(view, "已离开观察页");
        return;
      }
      const live = currentOcReport(view);
      syncOcWatch(view, live);
      if (!live?.reading.fresh) renderOcReport();
    }, 1000);
  }
  syncOcWatch(view, current);
}

function renderOcReport() {
  const view = state.ocReport;
  const current = currentOcReport(view);
  if (!current) {
    if (view?.watch && !view.watch.reason) {
      stopOcWatch(view, "目标显卡已变化");
      toast("目标显卡已变化，已结束计时观察");
    }
    $("#ocReportDialog").close();
    state.ocReport = null;
    return;
  }
  syncOcWatch(view, current);
  $("#ocReportTitle").textContent = `GPU ${view.index} · ${current.gpu.name || current.agent.name}`;
  $("#ocReportBody").innerHTML = ocReportMarkup(current.reading);
  for (const [mode, id] of [["power", "#ocRestorePower"], ["stable", "#ocRestoreStable"]]) {
    const allowed = canRestoreOc(current, mode);
    $(id).classList.toggle("hidden", !allowed);
    $(id).disabled = !allowed || view.pending;
  }
}

function openOcReport(uuid, index) {
  const agent = state.selectedAgent;
  if (!supportsOcManager(agent)) return;
  stopOcWatch(state.ocReport, "切换显卡");
  state.ocReport = {uuid, index, agentId: agent.id, epoch: state.authEpoch, pending: false};
  $("#ocReportError").textContent = "";
  renderOcReport();
  if (state.ocReport) $("#ocReportDialog").showModal();
}

async function restoreOcReport(mode) {
  const view = state.ocReport;
  if (!view || view.pending) return;
  const current = currentOcReport(view);
  if (!canRestoreOc(current, mode)) {
    renderOcReport();
    $("#ocReportError").textContent = "状态已变化，暂不可恢复。请等待下一次回读。";
    return;
  }
  const {agent, reading} = current;
  const row = reading.row;
  const change = mode === "power"
    ? `仅恢复功耗上限至 ${reading.desired.power_limit_w} W。不会重新应用高偏移。`
    : `恢复 ${formatTime(row.stable.at, false)} 记录的稳定配置？\n${gpuOcParameterSummary(row.stable.setting, true)}\n${ocPolicySummary(row.stable.policy)}\n\n这会替换本卡的单卡设置和运行策略。`;
  if (!window.confirm(`${agent.name} · GPU ${view.index}\n${view.uuid}\n\n${change}`)) return;
  const latest = currentOcReport(view);
  if (!canRestoreOc(latest, mode) || latest.reading.row.observed_at !== row.observed_at) {
    $("#ocReportError").textContent = "读数已更新，请重新确认。";
    return;
  }
  view.pending = true;
  $("#ocReportError").textContent = "";
  renderOcReport();
  try {
    const result = await api(`/api/agents/${encodeURIComponent(agent.id)}/gpu-oc/restore`, {
      method: "POST", body: {gpu_uuid: view.uuid, index: view.index, mode, observed_at: row.observed_at},
    });
    if (state.ocReport !== view) return;
    stopOcWatch(view, "已请求恢复配置");
    $("#ocReportDialog").close();
    // A successful restore supersedes the draft loaded before the report.
    const target = state.deviceGpuOcTarget;
    if (target && target.agentId === view.agentId && target.uuid === view.uuid && target.index === view.index
        && $("#deviceGpuOcDialog").open) $("#deviceGpuOcDialog").close();
    state.ocReport = null;
    toast(result.deferred ? "已保存，等待下次应用" : "恢复请求已提交，请留意后续回读");
    await refreshAll(true);
  } catch (error) {
    if (state.ocReport === view) $("#ocReportError").textContent = error.message;
  } finally {
    view.pending = false;
    if (state.ocReport === view) renderOcReport();
  }
}

function ocTemplateAgent(view) {
  if (!view || state.ocTemplates !== view || view.epoch !== state.authEpoch
      || state.selectedAgent?.id !== view.agentId || !$("#ocManagerDialog").open) return null;
  const agent = state.agents.find((item) => item.id === view.agentId);
  return canManageOc(agent) ? agent : null;
}

function ocEditHeaders(revision) {
  if (typeof revision !== "string" || !/^[0-9a-f]{64}$/.test(revision)) {
    throw new Error("缺少 OC 编辑版本，请保留输入并重新打开模板库。");
  }
  return {"X-RigPilot-Edit-Revision": revision};
}

function ocBindingRules(agent) {
  const settings = agent?.oc_manager || {};
  return {enabled: settings.enabled === true, bindings: {...settings.bindings}};
}

function ocRuleKey(rules) {
  return JSON.stringify([rules.enabled, Object.entries(rules.bindings).sort(([a], [b]) => a.localeCompare(b))]);
}

function renderOcBindings(view) {
  const sheetId = $("#ocSheetSelect").value;
  const select = $("#ocBindingSelect");
  select.innerHTML = '<option value="">按条件自动匹配</option>' + view.templates.map((item) =>
    `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join("");
  const binding = view.rules.bindings[sheetId];
  if (binding && !view.templates.some((item) => item.id === binding)) {
    select.append(new Option("指定模板不可用，请重新选择", binding));
  }
  select.value = binding || "";
  select.disabled = !sheetId;
  $("#ocPreviewButton").disabled = !sheetId;
  const count = Object.keys(view.rules.bindings).length;
  $("#ocBindingHint").textContent = sheetId
    ? `已指定 ${count} 张飞行表。指定模板仍需满足适用条件。`
    : "暂无飞行表，可先创建共享模板。";
  $("#ocPreviewRows").innerHTML = "";
  $("#ocManagerError").textContent = "";
}

function ocTemplateSummary(item) {
  const describe = (scope, values) => {
    const parameters = gpuOcParameterSummary(values.setting || {}, true);
    if (!parameters) return {scope, text:"不超频"};
    return {scope, text:parameters, policy:ocPolicySummary(values.policy)};
  };
  if (!item.profiles) {
    return [describe([item.model, item.brand].filter(Boolean).join(" · ") || "不限型号", item)];
  }
  return item.profiles.flatMap(p => {
    const result = [];
    if (p.setting && Object.keys(p.setting).length) result.push(describe(p.model + " · 通用", p));
    for (const b of p.brands || []) result.push(describe(p.model + " · " + b.brand, b));
    return result;
  });
}

function renderOcLibrary(view) {
  const list = $("#ocTemplateList");
  list.innerHTML = view.templates.map((item) => {
    const matches = item.profiles
      ? [item.algorithm || "不限算法", item.profiles.length + " 种型号"].join(" · ")
      : [item.algorithm, item.model, item.brand].filter(Boolean).join(" · ") || "默认模板";
    const lines = ocTemplateSummary(item).map(({scope, text, policy}) =>
      `<div class="oc-library-scope"><b>${escapeHtml(scope)}</b><span>${escapeHtml(text)}</span>
        ${policy ? `<small>${escapeHtml(policy)}</small>` : ""}</div>`).join("");
    return `<article class="oc-library-row">
      <div><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(matches)}</small></div>
      <div class="oc-row-actions">
        <button type="button" class="btn btn-small btn-secondary" data-oc-edit="${escapeHtml(item.id)}">编辑</button>
        ${state.user?.role === "admin" ? `<button type="button" class="btn btn-small btn-secondary danger-text" data-oc-remove="${escapeHtml(item.id)}">删除</button>` : ""}
      </div>
      ${lines}
    </article>`;
  }).join("") || '<p class="oc-empty">暂无共享模板。可按算法、显卡型号或品牌创建。</p>';
  renderOcBindings(view);
}

function setOcTemplatePending(view, pending) {
  view.pending = pending;
  if (state.ocTemplates !== view) return;
  $("#ocManagerControls").disabled = $("#ocManagerSave").disabled = pending || !view.ready;
  $("#ocEditorControls").disabled = $("#ocEditorSave").disabled = pending;
}

async function loadOcLibrary(view) {
  const templates = await api("/api/oc-templates");
  if (!ocTemplateAgent(view)) return;
  if (!Array.isArray(templates)) throw new Error("模板库响应不完整，请关闭重试。");
  view.templates = templates;
  renderOcLibrary(view);
  view.ready = true;
}

async function openOcTemplates() {
  const agent = state.selectedAgent;
  if (!canManageOc(agent)) return;
  const rules = ocBindingRules(agent);
  const view = {agentId: agent.id, epoch: state.authEpoch, rules, original: ocRuleKey(rules), revision: agent.oc_manager?.edit_revision,
    templates: [], ready: false, editor: null, pending: false};
  state.ocTemplates = view;
  $("#ocManagerAgent").textContent = agent.name;
  $("#ocManagerEnabled").checked = rules.enabled;
  $("#ocManagerError").textContent = "";
  $("#ocManagerNotice").textContent = "正在读取模板…";
  $("#ocPreviewRows").innerHTML = $("#ocTemplateList").innerHTML = $("#ocBindingSelect").innerHTML = "";
  $("#ocBindingHint").textContent = "";
  const sheets = $("#ocSheetSelect");
  sheets.innerHTML = state.flightSheets.map((sheet) => `<option value="${escapeHtml(sheet.id)}">${escapeHtml(sheet.name)}${sheet.algorithm ? ` · ${escapeHtml(sheet.algorithm)}` : ""}</option>`).join("")
    || '<option value="">暂无飞行表</option>';
  const activeId = miningStatusForAgent(agent)?.flight_sheet_id;
  if (state.flightSheets.some((sheet) => sheet.id === activeId)) sheets.value = activeId;
  setOcTemplatePending(view, true);
  $("#ocManagerDialog").showModal();
  try {
    await loadOcLibrary(view);
  } catch (error) {
    if (ocTemplateAgent(view)) $("#ocManagerError").textContent = error.message;
  } finally {
    if (ocTemplateAgent(view)) {
      $("#ocManagerNotice").textContent = "";
      setOcTemplatePending(view, false);
    }
  }
}

function ocPreviewMarkup(rows, agent, active, skipped = []) {
  const settings = [...rows, ...skipped.map(row => ({...row, excluded:true}))]
    .sort((a, b) => a.index - b.index).map((row) => {
      const gpu = agent.metrics?.gpus?.find((item) => gpuMetricIndex(item) === row.index && gpuMetricUuid(item) === row.gpu_uuid);
      if (!gpu) throw new Error("显卡已变化，请重新预览。");
      const summary = row.excluded ? "品牌覆盖留空 · 不超频" : gpuOcParameterSummary(row.setting || {}, true);
      const source = row.excluded ? "品牌覆盖" : ocSourceText(row.source);
      const detail = [gpu.name, row.brand || gpu.board_vendor, row.excluded ? "" : ocPolicySummary(row.policy)].filter(Boolean);
      return `<article class="oc-preview-row"><b>GPU ${row.index}</b><div>
        <strong>${escapeHtml([source, row.template_name].filter(Boolean).join(" · "))}</strong>
        <span>${escapeHtml(summary)}</span><small>${escapeHtml(detail.join(" · "))}</small></div></article>`;
    });
  return `<p>${active ? "预览" : "试算 · 设备开关未选中"} · 命中 ${rows.length} 张显卡${skipped.length ? `，跳过 ${skipped.length} 张` : ""}，未下发</p>${settings.join("")}`;
}

async function previewOcRules() {
  const view = state.ocTemplates;
  const agent = ocTemplateAgent(view);
  if (!agent || view.pending || !view.ready) return;
  const sheetId = $("#ocSheetSelect").value;
  if (!sheetId) return;
  $("#ocManagerError").textContent = "";
  $("#ocPreviewRows").textContent = "正在核对显卡和飞行表…";
  setOcTemplatePending(view, true);
  try {
    const result = await api(`/api/agents/${encodeURIComponent(agent.id)}/gpu-oc/preview`, {
      method: "POST", body: {flight_sheet_id: sheetId, enabled: true, bindings: {...view.rules.bindings}},
    });
    const latest = ocTemplateAgent(view);
    if (!latest) return;
    $("#ocPreviewRows").innerHTML = ocPreviewMarkup(result.rows, latest, view.rules.enabled, result.skipped);
  } catch (error) {
    if (ocTemplateAgent(view)) {
      $("#ocPreviewRows").textContent = "";
      $("#ocManagerError").textContent = error.message;
    }
  } finally {
    setOcTemplatePending(view, false);
  }
}

async function saveOcRules(event) {
  event.preventDefault();
  const view = state.ocTemplates;
  const agent = ocTemplateAgent(view);
  if (!agent || view.pending || !view.ready) return;
  const error = $("#ocManagerError");
  error.textContent = "";
  if (ocRuleKey(ocBindingRules(agent)) !== view.original) {
    error.textContent = "设备规则已变化，请关闭后重新载入。";
    return;
  }
  const {enabled, bindings} = view.rules;
  const summary = Object.entries(bindings).map(([id, templateId]) => {
    const name = state.flightSheets.find((sheet) => sheet.id === id)?.name || "未找到飞行表";
    const template = view.templates.find((item) => item.id === templateId);
    return `${name} → ${template?.name || "未找到模板"}`;
  });
  const prompt = [`确认${enabled ? "启用" : "关闭"}“${agent.name}”的统一 OC 管理？`,
    ...summary, "设备规则在下次下发飞行表时生效。此次不下发任务。"].join("\n");
  if (!window.confirm(prompt)) return;
  setOcTemplatePending(view, true);
  try {
    await api(`/api/agents/${encodeURIComponent(agent.id)}/gpu-oc/manager`, {
      method: "PUT", headers: ocEditHeaders(view.revision), body: {enabled, bindings: {...bindings}},
    });
    if (!ocTemplateAgent(view)) return;
    $("#ocManagerDialog").close();
    state.ocTemplates = null;
    toast("已保存设备规则，下次下发飞行表时生效");
    await refreshAll(true);
  } catch (requestError) {
    if (ocTemplateAgent(view)) error.textContent = requestError.message;
  } finally {
    setOcTemplatePending(view, false);
  }
}

function ocLabel(value) {
  if (typeof value !== "string" || /[\x00-\x1f\x7f]/.test(value)) return "";
  const label = value.trim().replace(/\s+/g, " ");
  return label.length <= 64 ? label : "";
}

function ocModelKey(value) {
  return ocLabel(value).toLowerCase().replace(/^(?:nvidia )?(?:geforce )?(?:rtx |gtx )?/, "");
}

function ocFleetCatalog(agents) {
  const models = new Map();
  const monitorOnly = new Map();
  for (const agent of agents) {
    if (!Array.isArray(agent?.metrics?.gpus)) continue;
    for (const gpu of agent.metrics.gpus) {
      const eligible = gpuMetricIsNvidia(gpu);
      const name = ocLabel(gpu?.name);
      const label = eligible ? name.replace(/^(?:nvidia )?(?:geforce )?/i, "") : name;
      const key = eligible ? ocModelKey(label) : label.toLowerCase();
      if (!key || /^(?:unknown|unknown gpu|nvidia|n\/a|gpu|未知|未上报|—|-)$/i.test(key)) continue;
      const catalog = eligible ? models : monitorOnly;
      if (!catalog.has(key)) catalog.set(key, {model:label, count:0, brands:new Map()});
      const entry = catalog.get(key);
      entry.count++;
      // Resolve PCI IDs before the reported string just as the controller does.
      const registry = globalThis.RigPilotPciIdentity;
      const brand = ocLabel(registry ? registry.boardVendorLabel(gpu.board_vendor_id, gpu.board_vendor) : gpu.board_vendor);
      if (!brand || /^(?:unknown(?: brand)?|n\/a|未知品牌|品牌未上报|—|-)$/i.test(brand)) continue;
      const id = brand.toLowerCase();
      if (!entry.brands.has(id)) entry.brands.set(id, {brand, count:0});
      entry.brands.get(id).count++;
    }
  }
  return {models, monitorOnly};
}

function ocChoice(label, count, selected, toggle) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "oc-choice";
  button.setAttribute("aria-pressed", String(selected));
  button.innerHTML = `<span>${escapeHtml(label)}</span><small>${count ? count + " 张" : "未上报"}</small>`;
  button.addEventListener("click", () => {
    const on = button.getAttribute("aria-pressed") !== "true";
    if (toggle(on) !== false) button.setAttribute("aria-pressed", String(on));
  });
  return button;
}

function ocSettingPanel(title, source, override = false) {
  const el = document.createElement("section");
  el.className = "oc-values" + (override ? " oc-brand-values" : "");
  const fields = [
    ["power_limit_w", "功耗上限", "W", 0, null, "any"],
    ["core_clock_offset_mhz", "核心偏移", "MHz", -2000, 2000],
    ["core_clock_lock_mhz", "核心锁频", "MHz", 100, 5000],
    ["memory_clock_offset_mhz", "显存偏移", "MHz", -5000, 5000],
    ["memory_clock_lock_mhz", "显存锁频", "MHz", 100, 20000],
    ["fan_percent", "固定转速", "%", 30, 100],
  ];
  el.innerHTML = `<div class="oc-values-head"><strong>${escapeHtml(title)}</strong>
    <small aria-live="polite"></small></div>
    <div class="oc-inputs oc-triple">${fields.map(([key, label, unit, min, max, step = 1]) =>
      `<label>${label}<span class="oc-unit-field"><input type="number" data-oc-setting="${key}"
        step="${step}" min="${min}"${max ? ` max="${max}"` : ""} value="${escapeHtml(source?.setting?.[key])}"
        aria-label="${escapeHtml(title + " " + label + " " + unit)}" placeholder="${override ? "不设置" : "选填"}"><small>${unit}</small></span></label>`).join("")}
    </div><div class="oc-policy"></div>`;
  mountOcPolicy($(".oc-policy", el), source?.policy);
  const badge = $(".oc-values-head small", el);
  const summarize = () => {
    const fields = $$("[data-oc-setting]", el);
    const count = fields.filter(input => input.value.trim()).length;
    const invalid = fields.some(input => !input.validity.valid ||
      (input.value.trim() && !gpuOcNumberIsValid(Number(input.value), input.dataset.ocSetting)));
    badge.textContent = invalid ? "检查参数" : count ? "已设 " + count + " 项" : override ? "不超频" : "未设置";
    badge.classList.toggle("oc-unset", !count);
    badge.classList.toggle("oc-invalid", invalid);
  };
  el.addEventListener("input", summarize);
  summarize();
  return el;
}

function ocReadSettings(el, scope) {
  const setting = {};
  try {
    for (const input of $$("[data-oc-setting]", el)) {
      const field = input.dataset.ocSetting;
      if (!input.validity.valid || !gpuOcFields.includes(field)) {
        input.focus();
        throw new Error("请检查参数范围和数值格式。");
      }
      if (!input.value.trim()) continue;
      const value = Number(input.value);
      if (!gpuOcNumberIsValid(value, field)) {
        input.focus();
        throw new Error("请检查功耗上限，数值须大于 0。");
      }
      setting[field] = value;
    }
    const policy = readOcPolicy($(".oc-policy", el), setting);
    if (!Object.keys(setting).length && (policy.delay_seconds || policy.wait_for_load || policy.recover_power || policy.fan)) {
      throw new Error("未填写参数时请关闭运行策略。");
    }
    return {setting, policy};
  } catch (error) {
    el.closest("details.oc-target").open = true;
    el.scrollIntoView({block:"center"});
    throw new Error(`${scope} · ${error.message}`);
  }
}

function ocTargetPanel(entry, initial) {
  const any = !entry.model;
  const el = document.createElement("details");
  el.className = "oc-target";
  el.open = true;
  el.dataset.ocModel = entry.model;
  const meta = entry.count ? `${entry.count} 张 · ${entry.brands.size} 个品牌` : "当前未上报";
  el.innerHTML = `<summary><strong>${escapeHtml(entry.model || "不限型号")}</strong>
    <small>${any ? "按算法和品牌匹配" : meta}</small></summary>`;
  const base = ocSettingPanel(any ? "通用参数" : "型号通用参数", initial);
  if (any) {
    const input = document.createElement("label");
    input.className = "oc-any-brand";
    input.innerHTML = `适用品牌<input id="ocBrand" type="text" maxlength="64" list="ocBrandList" autocomplete="off"
      placeholder="不限品牌" value="${escapeHtml(initial?.brand)}"><datalist id="ocBrandList">${
      [...entry.brands.values()].map(b => `<option value="${escapeHtml(b.brand)}"></option>`).join("")}</datalist>`;
    el.append(input, base);
    return {el, base};
  }
  const area = document.createElement("section");
  area.className = "oc-brand-picker";
  area.innerHTML = `<div class="oc-model-head"><h3>品牌覆盖 <small>可多选</small></h3><span></span></div>
    <div class="oc-options" role="group" aria-label="${escapeHtml(entry.model)} 品牌"></div>
    <p class="oc-note">选中品牌后，参数和策略独立生效。留空项不设置，全部留空则该品牌不超频。</p>`;
  const choices = $(".oc-options", area);
  const available = new Map(entry.brands);
  const original = new Map((initial?.brands || []).map(b => [b.brand.toLowerCase(), b]));
  for (const [key, item] of original) {
    if (!available.has(key)) available.set(key, {brand:item.brand, count:0});
  }
  const selected = new Map();
  const saved = new Map();
  const sections = document.createElement("div");
  const badge = $(".oc-model-head span", area);
  const update = () => { badge.textContent = selected.size ? `已选 ${selected.size} 个` : "可选"; };
  for (const [key, {brand, count}] of available) {
    const change = (on) => {
      if (on) {
        if (!saved.has(key)) {
          const panel = ocSettingPanel(entry.model + " · " + brand, original.get(key), true);
          panel.dataset.ocBrand = brand;
          saved.set(key, panel);
        }
        const panel = saved.get(key);
        selected.set(key, panel);
        sections.append(panel);
      } else {
        selected.get(key)?.remove();
        selected.delete(key);
      }
      update();
    };
    const checked = original.has(key);
    if (checked) change(true);
    choices.append(ocChoice(brand, count, checked, change));
  }
  if (!available.size) choices.textContent = "该型号暂未上报可识别的品牌。";
  update();
  el.append(base, area, sections);
  return {el, base, selected};
}

function openOcEditor(item = null) {
  const view = state.ocTemplates;
  if (!ocTemplateAgent(view) || view.pending || !view.ready) return;
  const form = $("#ocEditorForm");
  form.reset();
  $("#ocEditorTitle").textContent = item ? "编辑模板" : "新建模板";
  $("#ocTemplateName").value = item?.name || "";
  $("#ocAlgorithm").value = item?.algorithm || "";
  $("#ocAlgorithmList").innerHTML = [...new Set(state.flightSheets.flatMap(s => [s.algorithm, s.secondary?.algorithm])
    .map(ocLabel).filter(Boolean))].map(v => `<option value="${escapeHtml(v)}"></option>`).join("");
  // Snapshot the full inventory on open. Periodic refreshes must not erase drafts.
  const {models: catalog, monitorOnly} = ocFleetCatalog(state.agents);
  const other = $("#ocOtherModels");
  other.open = false;
  other.classList.toggle("hidden", monitorOnly.size === 0);
  $("p", other).textContent = [...monitorOnly.values()].map(entry =>
    [entry.model, [...entry.brands.values()].map(b => b.brand).join("、"), entry.count + " 张"]
      .filter(Boolean).join(" · ")).join("\n");
  const fleetModels = catalog.size;
  const count = [...catalog.values()].reduce((n, entry) => n + entry.count, 0);
  const models = new Map();
  const profiles = item?.profiles || (item?.model ? [item.brand
    ? {model:item.model, brands:[item]} : item] : []);
  const prior = new Map(profiles.map(p => [ocModelKey(p.model), p]));
  for (const [key, p] of prior) {
    if (!catalog.has(key)) catalog.set(key, {model:p.model, count:0, brands:new Map()});
  }
  const active = new Map();
  const editor = {item, active};
  view.editor = editor;
  const picker = $("#ocModelList");
  const search = $("#ocModel");
  const section = $("#ocTemplateSettings");
  const anyButton = $("#ocAnyModel");
  const error = $("#ocEditorError");
  picker.replaceChildren();
  section.replaceChildren();
  search.value = "";
  anyButton.classList.toggle("hidden", Boolean(item?.profiles));
  anyButton.setAttribute("aria-pressed", "false");
  const refresh = () => {
    $("#ocModelCount").textContent = active.has("") ? "不限型号" : `已选 ${active.size} 种`;
    $("#ocEditorEmpty").classList.toggle("hidden", !!active.size);
    error.textContent = "";
  };
  function select(key, on) {
    if (view.editor !== editor || view.pending) return false;
    const model = models.get(key);
    if (on) {
      if (key && active.size - Number(active.has("")) >= 64) {
        error.textContent = "每个模板最多选择 64 种型号。";
        return false;
      }
      if ((key && active.has("")) || (!key && active.size)) {
        if (!window.confirm("切换匹配范围后，只保存新范围中的参数。继续吗？")) return false;
        for (const id of [...active.keys()]) select(id, false);
      }
      if (!model.panel) model.panel = ocTargetPanel(model.entry, model.initial);
      active.set(key, model.panel);
      section.append(model.panel.el);
    } else {
      model.panel.el.remove();
      active.delete(key);
    }
    model.button.setAttribute("aria-pressed", String(on));
    refresh();
    return true;
  }
  function add(key, entry) {
    const button = ocChoice(entry.model, entry.count, false, on => select(key, on));
    button.dataset.ocPickModel = key;
    models.set(key, {entry, initial:prior.get(key), button});
    picker.append(button);
  }
  const allBrands = new Map();
  for (const [key, entry] of [...catalog].sort((a,b)=>a[1].model.localeCompare(b[1].model, "zh-CN", {numeric:true}))) {
    add(key, entry);
    for (const [id, b] of entry.brands) allBrands.set(id, b);
  }
  models.set("", {entry:{model:"",brands:allBrands}, button:anyButton,
    initial:item && !item.model && !item.profiles ? item : null});
  anyButton.onclick = () => select("", !active.has(""));
  const filter = () => {
    const query = search.value.trim().toLowerCase();
    let visible = 0;
    for (const [key, row] of models) {
      if (!key) continue;
      const hit = !query || row.entry.model.toLowerCase().includes(query) || key.includes(ocModelKey(query) || query);
      row.button.classList.toggle("hidden", !hit);
      if (hit) visible++;
    }
    const unsupported = monitorOnly.has(query) && !catalog.has(ocModelKey(query));
    $("#ocModelAdd").disabled = !ocModelKey(query) || unsupported;
    $("#ocModelHint").textContent = unsupported ? "该型号仅支持监控。" : query && !visible ? "没有匹配的型号，可手动添加。" :
      `全部已登记设备 · 最近上报 ${fleetModels} 种 NVIDIA 型号，共 ${count} 张。每种型号单独设置。`;
  };
  const addCurrent = () => {
    if ($("#ocModelAdd").disabled) return;
    const model = ocLabel(search.value);
    const key = ocModelKey(model);
    if (!key) return;
    if (!models.has(key)) add(key, {model, count:0, brands:new Map()});
    if (!active.has(key) && !select(key, true)) return;
    search.value = "";
    filter();
  };
  search.oninput = filter;
  search.onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      addCurrent();
    }
  };
  $("#ocModelAdd").onclick = addCurrent;
  filter();
  for (const key of prior.keys()) select(key, true);
  if (item && !profiles.length) select("", true);
  refresh();
  $("#ocEditorDialog").showModal();
  $("#ocEditorDialog").scrollTop = 0;
}

function collectOcTemplate() {
  const name = $("#ocTemplateName").value.trim();
  if (!name) throw new Error("请输入模板名称。");
  const algorithm = $("#ocAlgorithm").value.trim();
  const {active} = state.ocTemplates.editor;
  if (!active.size) throw new Error("请先选择显卡型号。");
  if (active.has("")) {
    const branch = ocReadSettings(active.get("").base, "不限型号");
    if (!Object.keys(branch.setting).length) throw new Error("请至少填写一项显卡参数。");
    return {name, algorithm, model:"", brand:$("#ocBrand").value.trim(), ...branch};
  }
  const profiles = [];
  for (const {el, base, selected} of active.values()) {
    const model = el.dataset.ocModel;
    const values = ocReadSettings(base, model);
    const brands = [...selected.values()].map(panel => {
      const brand = panel.dataset.ocBrand;
      return {brand, ...ocReadSettings(panel, model+" · "+brand)};
    });
    if (!Object.keys(values.setting).length && !brands.some(b=>Object.keys(b.setting).length)) {
      el.open = true;
      base.scrollIntoView({block:"center"});
      throw new Error(`${model} · 请在通用参数或品牌中至少填写一项参数。`);
    }
    profiles.push({model, ...values, brands});
  }
  return {name, algorithm, profiles};
}

async function changeOcTemplate(remove = null) {
  if (remove && state.user?.role !== "admin") return;
  const view = state.ocTemplates;
  if (!ocTemplateAgent(view) || view.pending || !view.ready) return;
  const editor = view.editor;
  if (!remove && (!editor || !$("#ocEditorDialog").open)) return;
  const target = remove || editor.item;
  const error = remove ? $("#ocManagerError") : $("#ocEditorError");
  error.textContent = "";
  let body;
  try {
    if (!remove) body = collectOcTemplate();
  } catch (validationError) {
    error.textContent = validationError.message;
    return;
  }
  const prompt = remove ? '确认从共享模板库删除“' + remove.name + '”？'
    : ['确认' + (target ? "更新" : "新建") + '共享模板“' + body.name + '”？',
       body.algorithm || "不限算法",
       ...ocTemplateSummary(body).map(line => [line.scope, line.text, line.policy].filter(Boolean).join(" · "))].join("\n");
  if (!window.confirm(`${prompt}\n\n此操作会影响所有启用模板的设备。已运行的矿工不会立即改变。`)) return;
  setOcTemplatePending(view, true);
  let changed = false;
  try {
    await api("/api/oc-templates" + (target ? "/" + encodeURIComponent(target.id) : ""), {
      method: remove ? "DELETE" : target ? "PUT" : "POST",
      ...(target ? {headers: ocEditHeaders(target.edit_revision)} : {}),
      ...(remove ? {} : {body}),
    });
    if (!ocTemplateAgent(view)) return;
    changed = true;
    if (remove) {
      for (const [id, value] of Object.entries(view.rules.bindings)) {
        if (value === remove.id) delete view.rules.bindings[id];
      }
    } else if (view.editor === editor) {
      view.editor = null;
      $("#ocEditorDialog").close();
    }
    view.ready = false;
    await loadOcLibrary(view);
    if (ocTemplateAgent(view)) $("#ocManagerNotice").textContent = remove ? "已删除共享模板" : "已保存共享模板";
  } catch (requestError) {
    if (!ocTemplateAgent(view)) return;
    if (changed) $("#ocManagerError").textContent = "模板已变更，重新读取失败。请关闭后重新打开模板库。";
    else if (remove || view.editor === editor) error.textContent = requestError.message;
  } finally {
    setOcTemplatePending(view, false);
  }
}

function bindOcManager() {
  $("#deviceGpuOcReport").addEventListener("click", () => {
    const target = state.deviceGpuOcTarget;
    if (!target || target.pending || target.agentId !== state.selectedAgent?.id) return;
    openOcReport(target.uuid, target.index);
  });
  $("#ocWatchToggle").addEventListener("click", toggleOcWatch);
  const leave = () => {
    const view = state.ocReport;
    if (!view?.watch || view.watch.reason) return;
    stopOcWatch(view, "已离开页面，观察已结束");
    syncOcWatch(view, currentOcReport(view));
  };
  document.addEventListener("visibilitychange", () => { if (document.hidden) leave(); });
  document.defaultView?.addEventListener("pagehide", leave);
  $("#ocReportDialog").addEventListener("close", () => {
    if (!$("#ocReportDialog").open) {
      stopOcWatch(state.ocReport, "已关闭观察窗口");
      state.ocReport = null;
    }
  });
  $("#ocRestoreStable").addEventListener("click", () => restoreOcReport("stable"));
  $("#ocRestorePower").addEventListener("click", () => restoreOcReport("power"));
  $("#ocManagerDialog").addEventListener("close", () => {
    if (!$("#ocManagerDialog").open) state.ocTemplates = null;
  });
  $("#ocEditorDialog").addEventListener("close", () => {
    if ($("#ocEditorDialog").open) return;
    if (state.ocTemplates) state.ocTemplates.editor = null;
    $("#ocModel").oninput = $("#ocModel").onkeydown = null;
    $("#ocModelAdd").onclick = $("#ocAnyModel").onclick = null;
    $("#ocModelList").replaceChildren();
    $("#ocOtherModels p").textContent = "";
    $("#ocTemplateSettings").replaceChildren();
  });
  $("#ocManagerEnabled").addEventListener("change", (event) => {
    const view = state.ocTemplates;
    if (!ocTemplateAgent(view) || view.pending) return;
    view.rules.enabled = event.target.checked;
    renderOcBindings(view);
  });
  $("#ocSheetSelect").addEventListener("change", () => {
    if (ocTemplateAgent(state.ocTemplates)) renderOcBindings(state.ocTemplates);
  });
  $("#ocBindingSelect").addEventListener("change", (event) => {
    const view = state.ocTemplates;
    const sheetId = $("#ocSheetSelect").value;
    if (!ocTemplateAgent(view) || view.pending || !sheetId) return;
    if (event.target.value) view.rules.bindings[sheetId] = event.target.value;
    else delete view.rules.bindings[sheetId];
    renderOcBindings(view);
  });
  $("#ocPreviewButton").addEventListener("click", previewOcRules);
  $("#ocManagerForm").addEventListener("submit", saveOcRules);
  $("#ocTemplateAdd").addEventListener("click", () => openOcEditor());
  $("#ocTemplateList").addEventListener("click", (event) => {
    const button = event.target.closest("[data-oc-edit], [data-oc-remove]");
    if (!button || !ocTemplateAgent(state.ocTemplates)) return;
    const item = state.ocTemplates.templates.find((template) =>
      template.id === (button.dataset.ocEdit || button.dataset.ocRemove));
    if (!item) return;
    if (button.dataset.ocEdit) openOcEditor(item);
    else changeOcTemplate(item);
  });
  $("#ocEditorForm").addEventListener("submit", (event) => {
    event.preventDefault();
    changeOcTemplate();
  });
}

function gpuMemoryClockHint(gpus) {
  const lists = gpus.map((gpu) => gpu.supported_memory_clocks_mhz)
    .filter((clocks) => Array.isArray(clocks) && clocks.length);
  if (!lists.length) return "驱动未报告显存档位，提交时由 Agent 再校验";
  const common = lists[0].filter((mhz) => lists.every((clocks) => clocks.includes(mhz)));
  if (!common.length) return "所选卡没有共同的显存档位，可留空或恢复默认";
  const available = common.slice(0, 12).join("、") + (common.length > 12 ? "…" : "");
  const label = lists.length < gpus.length ? "部分显卡上报的可选值" : "可选档位";
  return `${label} ${available} MHz`;
}

function validateGpuMemoryClock(gpus, setting) {
  const requested = setting.memory_clock_lock_mhz;
  if (requested == null) return;
  const incompatible = gpus.filter((gpu) => {
    const clocks = gpu.supported_memory_clocks_mhz;
    return Array.isArray(clocks) && clocks.length && !clocks.includes(requested);
  });
  if (incompatible.length) {
    const indices = incompatible.map((gpu) => gpu.index).join("、");
    throw new Error(`GPU ${indices} 不支持显存锁频 ${requested} MHz。请选用驱动上报的档位或清空该项。`);
  }
}

function fillDeviceGpuOcControls(form, target, gpu, currentSetting) {
  $$('[data-device-gpu-control]', form).forEach((label) => {
    const field = label.dataset.deviceGpuControl;
    const supported = target.capabilities.includes(field);
    label.classList.toggle("hidden", !supported);
    const input = $("input", label);
    if (!input) return;
    input.disabled = !supported;
    const currentValue = currentSetting?.[field];
    input.value = supported && currentValue != null ? String(currentValue) : "";
    if (field === "memory_clock_lock_mhz") {
      const hint = $("small", label);
      if (hint) hint.textContent = gpuMemoryClockHint([gpu]);
    }
    if (field === "power_limit_w") {
      const range = gpuPowerRange(gpu);
      input.min = String(range.minimum ?? 0);
      input.max = range.maximum === null ? "" : String(range.maximum);
    }
    if (field === "fan_percent") {
      const hardwareMinimum = Number(gpu.fan_min_percent);
      const hardwareMaximum = Number(gpu.fan_max_percent);
      const minimum = Number.isFinite(hardwareMinimum) ? Math.max(30, hardwareMinimum) : 30;
      const maximum = Number.isFinite(hardwareMaximum) ? Math.min(100, hardwareMaximum) : 100;
      input.min = String(minimum);
      input.max = String(maximum);
      const hint = $("small", label);
      if (hint) hint.textContent = supported
        ? `NVML 手动风扇 ${minimum}-${maximum}%；停止挖矿或删除已保存 OC 后恢复驱动默认策略`
        : "NVML 手动风扇；当前显卡未确认支持";
    }
  });
}

function openDeviceGpuOc(index, selectedAgent = null) {
  const agent = selectedAgent || state.selectedAgent;
  const canOperate = state.user?.role === "operator" || state.user?.role === "admin";
  if (!agent || !canOperate) {
    toast("需要运维人员或管理员权限", "error");
    return;
  }
  if (agent.status !== "online") {
    toast("设备离线时不能下发 GPU OC", "error");
    return;
  }
  if (deviceRuntimePreparationReason(agent)) { toast(deviceRuntimePreparationReason(agent), "error"); return; }
  if (!agentVersionAtLeast(agent.agent_version, [0, 6, 16])) {
    toast("逐卡累计 OC 需要先将该设备升级到 Agent 0.6.16 或更高版本", "error");
    return;
  }
  const gpus = Array.isArray(agent.metrics?.gpus) ? agent.metrics.gpus : [];
  const gpu = gpus.find((candidate) => gpuMetricIndex(candidate) === index && gpuMetricIsNvidia(candidate) && gpuMetricUuid(candidate));
  if (!gpu) {
    toast("该 GPU 已不在设备最新上报列表中，请刷新后重试", "error");
    return;
  }
  if (agent.flight_gpu_oc_uuids?.includes(gpuMetricUuid(gpu))) {
    toast("这张卡的超频参数由当前飞行表管理", "error");
    return;
  }
  if (gpu.driver_available === false) {
    toast("显卡驱动异常，当前不能下发 OC", "error");
    return;
  }
  const form = $("#deviceGpuOcForm");
  form.reset();
  const capabilities = gpuOcCapabilities(gpu);
  if (!capabilities.length) {
    toast("该 GPU 未确认任何可用的 NVML OC 参数", "error");
    return;
  }
  const desiredEntry = gpuDesiredOcEntry(agent, gpu);
  state.deviceGpuOcTarget = { agentId: agent.id, index, uuid: gpuMetricUuid(gpu), name: gpu.name || `GPU ${index}`, capabilities, hasSaved: Boolean(desiredEntry) };
  $("#deviceGpuOcReport").classList.toggle("hidden", !ocReading(agent, gpu));
  $("#deviceGpuOcIndex").value = String(index);
  $("#deviceGpuOcTarget").textContent = `GPU ${index} · ${state.deviceGpuOcTarget.name}`;
  $("#deviceGpuOcTitle").textContent = `GPU ${index} OC 设置`;
  $("#deviceGpuOcError").textContent = "";
  const currentSetting = gpuStandaloneOcSetting(agent, gpu);
  state.deviceGpuOcTarget.initialSetting = { ...(currentSetting || {}) };
  fillDeviceGpuOcControls(form, state.deviceGpuOcTarget, gpu, currentSetting);
  if (supportsOcManager(agent)) {
    state.deviceGpuOcTarget.withPolicy = true;
    state.deviceGpuOcTarget.originalPolicy = desiredEntry?.policy;
    mountOcPolicy($("#ocSinglePolicy"), desiredEntry?.policy, {fanAvailable: capabilities.includes("fan_percent")});
  } else {
    $("#ocSinglePolicy").innerHTML = "";
  }
  const hasCurrentSetting = Boolean(currentSetting);
  $("#deviceGpuOcCapabilityHint").textContent = desiredEntry
    ? `已载入控制端为该卡保存的参数；停止挖矿只恢复硬件默认值，不会删除这里的配置。清空已填字段会恢复该项默认；原本空白且未填写的字段保持不变，0是数值。`
    : hasCurrentSetting
      ? `已载入 Agent 本地的旧应用记录；控制端尚未保存这组参数，确认下发后才会持久保存。`
      : `仅显示该显卡运行时确认支持的 ${capabilities.length} 项 NVML 参数。`;
  $("#deleteDeviceGpuOcButton").classList.toggle("hidden", !desiredEntry);
  setDeviceGpuOcPending(state.deviceGpuOcTarget, false);
  $("#deviceGpuOcDialog").showModal();
}

function setDeviceGpuOcPending(target, pending) {
  target.pending = pending;
  if (state.deviceGpuOcTarget === target) {
    $("#applyDeviceGpuOcButton").disabled = pending;
    $("#deviceGpuOcReport").disabled = pending;
    $("#deleteDeviceGpuOcButton").disabled = pending;
  } else if (state.deviceGpuOcBatchTarget === target) {
    syncDeviceGpuOcBatchSelection();
  }
}

function gpuOcNumberIsValid(value, field) {
  return Number.isFinite(value) && (field !== "power_limit_w" || value > 0);
}

function gpuPowerRange(gpu) {
  const read = (raw) => {
    if (!["number", "string"].includes(typeof raw)
        || typeof raw === "string" && !raw.trim()) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : null;
  };
  const minimum = read(gpu?.power_min_limit_w);
  const reportedMaximum = read(gpu?.power_max_limit_w);
  const maximum = reportedMaximum > 0 ? reportedMaximum : null;
  if (minimum !== null && maximum !== null && minimum > maximum) return { minimum: null, maximum: null };
  return { minimum, maximum };
}

function collectDeviceGpuOcSetting(target = state.deviceGpuOcTarget, form = $("#deviceGpuOcForm")) {
  if (!target || !Number.isInteger(target.index)) throw new Error("目标 GPU 已失效，请关闭后重试。");
  const setting = { index: target.index };
  const fields = target.capabilities.filter((field) => gpuOcFields.includes(field));
  fields.forEach((field) => {
    const input = $(`[data-device-gpu-field=${field}]`, form);
    if (input.validity?.badInput) throw new Error("请输入有效的 OC 数值，或清空以恢复该项默认。");
    const raw = input.value.trim();
    if (raw !== "") {
      const value = Number(raw);
      if (!gpuOcNumberIsValid(value, field)) throw new Error("请输入有效的 OC 数值；功耗上限须为正的有限数值。");
      setting[field] = value;
    }
    else if (target.initialSetting?.[field] != null) setting[field] = null;
  });
  if (Object.keys(setting).length === 1) throw new Error("至少填写或明确清空一项 OC 参数。");
  return setting;
}

async function submitDeviceGpuOc(target, form, error, button) {
  if (target?.pending || button.disabled) return;
  const agent = target ? state.agents.find((item) => item.id === target.agentId) : null;
  const canOperate = state.user?.role === "operator" || state.user?.role === "admin";
  error.textContent = "";
  if (!target || !agent || state.deviceGpuOcTarget !== target) {
    error.textContent = "设备或 GPU 已改变，请重新选择。";
    return;
  }
  if (!canOperate || agent.status !== "online") {
    error.textContent = canOperate ? "设备已离线，不能下发 GPU OC。" : "当前账号没有下发权限。";
    return;
  }
  const preparationReason = deviceRuntimePreparationReason(agent);
  if (preparationReason) { error.textContent = preparationReason; return; }
  if (!agentVersionAtLeast(agent.agent_version, [0, 6, 16])) {
    error.textContent = "逐卡累计 OC 需要 Agent 0.6.16 或更高版本。";
    return;
  }
  const currentGpu = Array.isArray(agent.metrics?.gpus)
    ? agent.metrics.gpus.find((gpu) => gpuMetricIndex(gpu) === target.index && gpuMetricIsNvidia(gpu))
    : null;
  if (!currentGpu || gpuMetricUuid(currentGpu) !== target.uuid
      || !gpuOcCapabilities(currentGpu).length) {
    error.textContent = "GPU Index、UUID 或支持能力已变化，请刷新设备后重新选择。";
    return;
  }
  if (currentGpu.driver_available === false) {
    error.textContent = "显卡驱动异常，当前不能下发 OC";
    return;
  }
  const currentCapabilities = gpuOcCapabilities(currentGpu);
  if (target.capabilities.some((field) => !currentCapabilities.includes(field))) {
    error.textContent = "显卡 OC 能力已变化，请刷新设备后重新选择。";
    return;
  }
  let setting;
  let policy;
  try {
    setting = collectDeviceGpuOcSetting(target, form);
    if (setting.memory_clock_lock_mhz != null) validateGpuMemoryClock([currentGpu], setting);
    if (target.withPolicy && gpuOcFields.some((field) => setting[field] != null)) {
      policy = ocPolicyRequest(agent, target, setting, [target]);
    }
  } catch (collectError) {
    error.textContent = collectError.message;
    return;
  }
  const policyText = policy ? `\n运行策略 · ${ocPolicySummary(policy)}` : "";
  const question = `确认向设备“${agent.name}”的 ${target.name}（GPU ${target.index}）下发以下 NVIDIA NVML 设置？\n\nGPU ${setting.index} · ${gpuOcEditSummary(setting)}${policyText}\n\n超频可能导致不稳定、过热或硬件损坏。Agent 本地限制仍会再次校验。`;
  if (!window.confirm(question)) return;
  setDeviceGpuOcPending(target, true);
  try {
    const request = {
      method: "POST",
      body: { vendor: "nvidia", gpu_uuid: target.uuid, setting },
    };
    if (policy !== undefined) request.body.policy = policy;
    const response = await api(`/api/agents/${encodeURIComponent(agent.id)}/gpu-oc/apply`, request);
    if (state.deviceGpuOcTarget !== target) return;
    $("#deviceGpuOcDialog").close();
    state.deviceGpuOcTarget = null;
    toast(response.deferred
      ? `GPU ${setting.index} OC 参数已保存；开始或重启挖矿后自动应用`
      : `GPU ${setting.index} OC 任务已进入队列`);
    await refreshAll(true);
  } catch (requestError) {
    if (state.deviceGpuOcTarget === target) error.textContent = requestError.message;
  } finally {
    setDeviceGpuOcPending(target, false);
  }
}

async function applyDeviceGpuOc() {
  return submitDeviceGpuOc(state.deviceGpuOcTarget, $("#deviceGpuOcForm"),
    $("#deviceGpuOcError"), $("#applyDeviceGpuOcButton"));
}

function batchDeviceGpuCandidates(agent) {
  return (Array.isArray(agent?.metrics?.gpus) ? agent.metrics.gpus : [])
    .filter((gpu) => gpuMetricIndex(gpu) != null && gpuMetricIsNvidia(gpu) && gpuMetricUuid(gpu)
      && gpu.driver_available !== false && !agent.flight_gpu_oc_uuids?.includes(gpuMetricUuid(gpu)))
    .map((gpu) => {
      const power = gpuPowerRange(gpu);
      return {
      index: gpuMetricIndex(gpu),
      uuid: gpuMetricUuid(gpu),
      name: gpu.name || `GPU ${gpuMetricIndex(gpu)}`,
      hasSavedOc: Boolean(gpuDesiredOcEntry(agent, gpu)),
      supported_memory_clocks_mhz: gpu.supported_memory_clocks_mhz,
      capabilities: gpuOcCapabilities(gpu),
      powerMin: power.minimum,
      powerMax: power.maximum,
      fanMin: Number(gpu.fan_min_percent),
      fanMax: Number(gpu.fan_max_percent),
      };
    });
}

function openDeviceGpuOcBatch() {
  const agent = state.selectedAgent;
  const canOperate = state.user?.role === "operator" || state.user?.role === "admin";
  if (!agent || !canOperate) {
    toast("需要运维人员或管理员权限", "error");
    return;
  }
  if (agent.status !== "online") {
    toast("设备离线时不能下发 GPU OC", "error");
    return;
  }
  if (deviceRuntimePreparationReason(agent)) { toast(deviceRuntimePreparationReason(agent), "error"); return; }
  if (!agentVersionAtLeast(agent.agent_version, [0, 6, 16])) {
    toast("批量累计 OC 需要先将该设备升级到 Agent 0.6.16 或更高版本", "error");
    return;
  }
  const gpus = batchDeviceGpuCandidates(agent);
  if (!gpus.length) {
    toast(agent.flight_gpu_oc_uuids?.length
      ? "当前飞行表已管理可用显卡的 OC，请在飞行表中调整"
      : "设备没有上报可安全识别的 NVIDIA GPU UUID", "error");
    return;
  }
  const form = $("#deviceGpuOcBatchForm");
  form.reset();
  state.deviceGpuOcBatchTarget = { agentId: agent.id, gpus, withPolicy: supportsOcManager(agent) };
  if (state.deviceGpuOcBatchTarget.withPolicy) mountOcPolicy($("#ocBatchPolicy"), null, {batch: true});
  else $("#ocBatchPolicy").innerHTML = "";
  $("#deviceGpuOcBatchError").textContent = "";
  $("#deviceGpuOcBatchResults").innerHTML = "";
  $("#deviceGpuOcBatchResults").classList.add("hidden");
  $("#deviceGpuOcBatchTargets").innerHTML = gpus.map((gpu) => `<label class="batch-choice">
    <input type="checkbox" data-device-gpu-oc-batch="${escapeHtml(gpu.uuid)}">
    <span><strong>GPU ${gpu.index} · ${escapeHtml(gpu.name)}</strong><small title="${escapeHtml(gpu.uuid)}">${escapeHtml(gpu.uuid)} · ${gpu.capabilities.length ? `${gpu.capabilities.length} 项运行时能力` : "未确认调节能力"} · ${gpu.hasSavedOc ? "已保存 OC" : "无已保存 OC"}</small></span>
  </label>`).join("");
  $$("[data-device-gpu-oc-batch]", $("#deviceGpuOcBatchTargets")).forEach((input) => input.addEventListener("change", syncDeviceGpuOcBatchSelection));
  syncDeviceGpuOcBatchSelection();
  $("#deviceGpuOcBatchDialog").showModal();
}

function selectedDeviceGpuOcBatchItems() {
  const target = state.deviceGpuOcBatchTarget;
  if (!target) return [];
  return $$("[data-device-gpu-oc-batch]:checked", $("#deviceGpuOcBatchTargets"))
    .map((input) => target.gpus.find((gpu) => gpu.uuid === input.dataset.deviceGpuOcBatch))
    .filter(Boolean);
}

function batchRangeIntersection(selected, minimumKey, maximumKey, fallbackMinimum, fallbackMaximum) {
  const minima = selected.map((gpu) => gpu[minimumKey]).filter(Number.isFinite);
  const maxima = selected.map((gpu) => gpu[maximumKey]).filter(Number.isFinite);
  const minimum = minima.length === selected.length ? Math.max(fallbackMinimum, ...minima) : fallbackMinimum;
  const maximum = maxima.length === selected.length ? Math.min(fallbackMaximum, ...maxima) : fallbackMaximum;
  return minimum <= maximum ? { minimum, maximum } : null;
}

function syncDeviceGpuOcBatchSelection() {
  const selected = selectedDeviceGpuOcBatchItems();
  $("#deviceGpuOcBatchSelectedCount").textContent = `已选择 ${selected.length} 张`;
  const allHaveSavedOc = selected.length > 0 && selected.every((gpu) => gpu.hasSavedOc);
  const intersection = selected.length
    ? gpuOcFields.filter((field) => selected.every((gpu) => gpu.capabilities.includes(field)))
    : [];
  $$("[data-device-gpu-batch-control]", $("#deviceGpuOcBatchForm")).forEach((label) => {
    const field = label.dataset.deviceGpuBatchControl;
    const supported = intersection.includes(field);
    label.classList.toggle("hidden", !supported);
    const input = $("input", label);
    const reset = $(`[data-device-gpu-batch-reset="${field}"]`, $("#deviceGpuOcBatchForm"));
    if (reset) { reset.disabled = !supported; if (!supported) reset.checked = false; }
    input.disabled = !supported || reset?.checked === true;
    if (!supported) input.value = "";
    if (field === "memory_clock_lock_mhz" && supported) {
      const hint = $("small", label);
      if (hint) hint.textContent = gpuMemoryClockHint(selected);
    }
  });
  const powerInput = $('[data-device-gpu-batch-field="power_limit_w"]', $("#deviceGpuOcBatchForm"));
  const powerMinima = selected.map((gpu) => gpu.powerMin).filter(Number.isFinite);
  const powerMaxima = selected.map((gpu) => gpu.powerMax).filter(Number.isFinite);
  powerInput.min = String(Math.max(0, ...powerMinima));
  powerInput.max = powerMaxima.length ? String(Math.min(...powerMaxima)) : "";
  const fanInput = $('[data-device-gpu-batch-field="fan_percent"]', $("#deviceGpuOcBatchForm"));
  const fanRange = batchRangeIntersection(selected, "fanMin", "fanMax", 30, 100);
  if (fanRange) {
    fanInput.min = String(fanRange.minimum);
    fanInput.max = String(fanRange.maximum);
  }
  $("#deviceGpuOcBatchCapabilityHint").textContent = !selected.length
    ? "请先明确勾选至少一张显卡；系统不会默认全选。"
    : intersection.length
      ? `所选 ${selected.length} 张显卡共同确认支持 ${intersection.length} 项参数：${intersection.join("、")}。${allHaveSavedOc ? "" : "清除 OC 仅可用于全部已有保存参数的选择。"}`
      : `所选显卡没有共同确认支持的 OC 参数；不能批量应用新参数。${allHaveSavedOc ? "仍可清除选中卡已保存的 OC。" : "当前选择也不能批量清除 OC。"}`;
  const pending = state.deviceGpuOcBatchTarget?.pending === true;
  $("#applyDeviceGpuOcBatchButton").disabled = pending || !selected.length || !intersection.length;
  $("#clearDeviceGpuOcBatchButton").disabled = pending || !allHaveSavedOc;
}

function validateCurrentBatchGpuTargets(agent, selected) {
  const current = batchDeviceGpuCandidates(agent);
  return selected.every((target) => current.some((gpu) => gpu.index === target.index && gpu.uuid === target.uuid));
}

function collectDeviceGpuOcBatchSetting() {
  const selected = selectedDeviceGpuOcBatchItems();
  if (!selected.length) throw new Error("请明确勾选至少一张显卡。");
  const intersection = gpuOcFields.filter((field) => selected.every((gpu) => gpu.capabilities.includes(field)));
  const setting = {};
  intersection.forEach((field) => {
    const input = $(`[data-device-gpu-batch-field=${field}]`, $("#deviceGpuOcBatchForm"));
    const raw = input.value.trim();
    const reset = $(`[data-device-gpu-batch-reset="${field}"]`, $("#deviceGpuOcBatchForm"));
    if (reset?.checked) setting[field] = null;
    else {
      if (input.validity?.badInput) throw new Error("请输入有效的 OC 数值，或明确选择恢复默认。");
      if (raw !== "") {
        const value = Number(raw);
        if (!gpuOcNumberIsValid(value, field)) throw new Error("请输入有效的 OC 数值；功耗上限须为正的有限数值。");
        setting[field] = value;
      }
    }
  });
  if (!Object.keys(setting).length) throw new Error("至少填写一项参数，或明确勾选要恢复默认的项目。");
  return setting;
}

function batchGpuConfirmationLines(selected) {
  return selected.map((gpu) => `GPU ${gpu.index} · ${gpu.name}\n${gpu.uuid}`).join("\n\n");
}

async function applyDeviceGpuOcBatch() {
  const target = state.deviceGpuOcBatchTarget;
  if (target?.pending) return;
  const agent = target ? state.agents.find((item) => item.id === target.agentId) : null;
  if (deviceRuntimePreparationReason(agent)) { $("#deviceGpuOcBatchError").textContent = deviceRuntimePreparationReason(agent); return; }
  const selected = selectedDeviceGpuOcBatchItems();
  const error = $("#deviceGpuOcBatchError");
  error.textContent = "";
  if (!target || !agent || agent.status !== "online") {
    error.textContent = "设备已改变或离线，请关闭弹窗后重试。";
    return;
  }
  if (!validateCurrentBatchGpuTargets(agent, selected)) {
    error.textContent = "至少一张 GPU 的 Index、UUID 或驱动可用状态已变化，请关闭弹窗、刷新设备后重新选择。";
    return;
  }
  let setting, policy;
  try {
    setting = collectDeviceGpuOcBatchSetting();
    if (target.withPolicy) policy = ocPolicyRequest(agent, target, setting, selected, true);
    if (setting.memory_clock_lock_mhz != null) {
      const current = batchDeviceGpuCandidates(agent).filter((gpu) => selected.some((item) => item.uuid === gpu.uuid));
      validateGpuMemoryClock(current, setting);
    }
  } catch (collectError) {
    error.textContent = collectError.message;
    return;
  }
  const policyText = policy ? `\n覆盖所选卡的运行策略 · ${ocPolicySummary(policy)}` : "";
  if (!window.confirm(`确认向设备“${agent.name}”明确选中的 ${selected.length} 张显卡应用同一组参数？\n\n${batchGpuConfirmationLines(selected)}\n\n${gpuOcEditSummary(setting)}${policyText}\n\n未勾选显卡绝不会改变。`)) return;
  setDeviceGpuOcPending(target, true);
  try {
    const response = await api(`/api/agents/${encodeURIComponent(agent.id)}/gpu-oc/batch-apply`, {
      method: "POST",
      body: { vendor: "nvidia", gpu_uuids: selected.map((gpu) => gpu.uuid), setting, ...(policy === undefined ? {} : {policy}) },
    });
    if (state.deviceGpuOcBatchTarget !== target) return;
    renderBatchOperationResults(
      $("#deviceGpuOcBatchResults"),
      selected.map((gpu) => ({ id: gpu.uuid, label: `GPU ${gpu.index} · ${gpu.name}`, detail: gpu.uuid })),
      response,
      ["gpu_uuid", "uuid"],
    );
    toast(response.deferred
      ? `已保存 ${selected.length} 张显卡的 OC 参数；开始或重启挖矿后自动应用`
      : `批量 OC 请求已提交，控制端已逐卡返回 ${selected.length} 项结果`);
    await refreshAll(true);
  } catch (requestError) {
    if (state.deviceGpuOcBatchTarget === target) error.textContent = requestError.message;
  } finally {
    setDeviceGpuOcPending(target, false);
  }
}

async function clearDeviceGpuOcBatch() {
  const target = state.deviceGpuOcBatchTarget;
  if (target?.pending) return;
  const agent = target ? state.agents.find((item) => item.id === target.agentId) : null;
  if (deviceRuntimePreparationReason(agent)) { $("#deviceGpuOcBatchError").textContent = deviceRuntimePreparationReason(agent); return; }
  const selected = selectedDeviceGpuOcBatchItems();
  const error = $("#deviceGpuOcBatchError");
  error.textContent = "";
  if (!target || !agent || agent.status !== "online" || !selected.length) {
    error.textContent = "设备已改变、离线或尚未选择显卡，请关闭弹窗后重试。";
    return;
  }
  if (!selected.every((gpu) => gpu.hasSavedOc)) {
    error.textContent = "批量清除只适用于全部已有保存 OC 的显卡；请取消未保存 OC 的选择。";
    return;
  }
  if (!validateCurrentBatchGpuTargets(agent, selected)) {
    error.textContent = "至少一张 GPU 的 Index、UUID 或驱动可用状态已变化，请关闭弹窗、刷新设备后重新选择。";
    return;
  }
  if (!window.confirm(`确认只清除设备“${agent.name}”明确选中的 ${selected.length} 张显卡 OC？\n\n${batchGpuConfirmationLines(selected)}\n\n控制端保存参数与硬件调节将只针对这些卡清除；未勾选显卡绝不会改变。`)) return;
  setDeviceGpuOcPending(target, true);
  try {
    const response = await api(`/api/agents/${encodeURIComponent(agent.id)}/gpu-oc/batch-clear`, {
      method: "POST",
      body: { vendor: "nvidia", gpu_uuids: selected.map((gpu) => gpu.uuid) },
    });
    if (state.deviceGpuOcBatchTarget !== target) return;
    renderBatchOperationResults(
      $("#deviceGpuOcBatchResults"),
      selected.map((gpu) => ({ id: gpu.uuid, label: `GPU ${gpu.index} · ${gpu.name}`, detail: gpu.uuid })),
      response,
      ["gpu_uuid", "uuid"],
    );
    toast(`批量清除请求已提交，控制端已逐卡返回 ${selected.length} 项结果`);
    await refreshAll(true);
  } catch (requestError) {
    if (state.deviceGpuOcBatchTarget === target) error.textContent = requestError.message;
  } finally {
    setDeviceGpuOcPending(target, false);
  }
}
function showPage(page) {
  if (["access", "agentReleases"].includes(page) && state.user?.role !== "admin") page = "dashboard";
  const changed = state.page !== page;
  if (changed && state.fleetNodesVisible) {
    state.fleetNodesVisible = false;
    renderDevices();
  }
  state.page = page;
  $("#fleetNodeVisibility").hidden = page !== "devices";
  const titles = {
    dashboard: ["CONTROL CENTER", "设备总览"], devices: ["FLEET", "设备管理"],
    wallets: ["PAYOUT", "钱包管理"], pools: ["POOLS", "矿池"], miners: ["MINER PACKAGES", "矿工软件库"], flights: ["FLIGHT SHEETS", "飞行表"], workload: ["WORKLOAD", "工作量"],
    agentReleases: ["AGENT RELEASES", "被控端版本"],
    access: ["SETTINGS", "系统设置"],
  };
  $$(".page").forEach((element) => element.classList.toggle("active", element.id === `${page}Page`));
  $$(".nav-item").forEach((element) => {
    const active = element.dataset.page === page;
    element.classList.toggle("active", active);
    if (!active) {
      element.removeAttribute("aria-current");
      return;
    }
    element.setAttribute("aria-current", "page");
    const nav = element.parentElement;
    if (changed && nav && nav.scrollWidth > nav.clientWidth) {
      // A page shortcut can activate a button outside the mobile nav strip.
      // Scroll the strip alone so a horizontal adjustment cannot move the page.
      const item = element.getBoundingClientRect(), strip = nav.getBoundingClientRect();
      // Leave room for both faded edges. Never fade the active label.
      const gutter = Math.min(20, Math.max(0, (nav.clientWidth - (item.right - item.left)) / 2));
      if (item.left < strip.left + gutter) nav.scrollLeft += item.left - strip.left - gutter;
      else if (item.right > strip.right - gutter) nav.scrollLeft += item.right - strip.right + gutter;
    }
  });
  $("#pageKicker").textContent = titles[page][0];
  $("#pageTitle").textContent = titles[page][1];
  if (changed) renderAll("page");
  state.syncNavigation?.();
  state.syncGateSpot?.();
  if (changed && document.scrollingElement) document.scrollingElement.scrollTop = 0;
  if (workloadRefreshDue()) refreshWorkloadSummary();
}

function captureDrawerState() {
  const content = $("#drawerContent");
  if (!content) return null;
  const active = document.activeElement;
  const fields = {};
  for (const id of ["agentDisplayName"]) {
    const element = $(`#${id}`, content);
    if (!element || element.dataset.dirty !== "true") continue;
    fields[id] = element.type === "checkbox" ? { checked: element.checked } : { value: element.value };
  }
  return {
    agentId: content.dataset.agentId,
    focusDisclosure: active?.tagName === "SUMMARY" ? active.parentElement?.dataset.disclosureKey || "" : "",
    scrollTop: content.scrollTop,
    gpuTableLeft: $(".device-detail-gpus > .table-wrap", content)?.scrollLeft || 0,
    focusGpuUuid: active && content.contains(active) ? active.dataset?.gpuUuid : null,
    focusLayout: active?.matches?.(".board-switch") ? ".board-switch"
      : active?.matches?.(".board-flight-toggle") ? ".board-flight-toggle" : "",
    fields,
    focusId: active && content.contains(active) ? active.id : "",
    selectionStart: typeof active?.selectionStart === "number" ? active.selectionStart : null,
    selectionEnd: typeof active?.selectionEnd === "number" ? active.selectionEnd : null,
  };
}

function restoreDrawerState(snapshot) {
  const content = $("#drawerContent");
  if (!snapshot || !content || content.dataset.agentId !== snapshot.agentId) return;
  for (const [id, saved] of Object.entries(snapshot.fields)) {
    const element = $(`#${id}`, content);
    if (!element) continue;
    if (element.type === "checkbox") element.checked = saved.checked;
    else if (element.value !== saved.value) element.value = saved.value;
    element.dataset.dirty = "true";
  }
  content.scrollTop = snapshot.scrollTop;
  const gpuTable = $(".device-detail-gpus > .table-wrap", content);
  if (gpuTable) gpuTable.scrollLeft = snapshot.gpuTableLeft;
  let focus = snapshot.focusId ? $(`#${snapshot.focusId}`, content) : null;
  if (snapshot.focusLayout) focus = $(snapshot.focusLayout, content);
  if (snapshot.focusGpuUuid) {
    focus = $$("button[data-device-gpu-oc]", content).find(button => button.dataset.gpuUuid === snapshot.focusGpuUuid);
  }
  if (snapshot.focusDisclosure) {
    focus = $$('details[data-disclosure-key]', content)
      .find((details) => details.dataset.disclosureKey === snapshot.focusDisclosure)?.querySelector("summary");
  }
  if (focus && !focus.disabled && focus !== document.activeElement) {
    focus.focus({ preventScroll: true });
    if (snapshot.selectionStart != null && typeof focus.setSelectionRange === "function") {
      focus.setSelectionRange(snapshot.selectionStart, snapshot.selectionEnd ?? snapshot.selectionStart);
    }
  }
}

function refreshSelectedAgentDrawer(preserveInputs = true) {
  const drawer = $("#deviceDrawer");
  const agent = state.selectedAgent;
  if (!agent || !drawer?.classList.contains("open")) return;
  renderDrawer(agent, preserveInputs);
}

async function openAgent(agentId) {
  const agent = state.agents.find((item) => item.id === agentId);
  if (!agent) return;
  state.controllerNodeView?.dialog.close();
  if ($("#minerCacheDialog")?.open) closeMinerCacheCleanup();
  state.drawerNetworkAgentId = null;
  state.selectedAgent = agent;
  state.deviceDetailTab = Array.isArray(agent.metrics?.gpus) && agent.metrics.gpus.length ? "gpus" : "overview";
  state.deviceLogRequestId += 1;
  state.deviceLog = null;
  state.deviceHashrateRequestId += 1;
  state.deviceHashrateHistory = null;
  state.selectedAgentTelemetry = [];
  state.selectedAgentTelemetryId = agent.id;
  const requestId = ++state.deviceTelemetryRequestId;
  const authEpoch = state.authEpoch;
  const stillCurrent = () => requestId === state.deviceTelemetryRequestId
    && authEpoch === state.authEpoch && state.selectedAgent?.id === agent.id;
  renderDrawer(agent, false);
  $("#drawerContent").scrollTop = 0;
  $("#backdrop").classList.remove("hidden");
  $("#deviceDrawer").classList.add("open");
  $("#deviceDrawer").setAttribute("aria-hidden", "false");
  state.setDrawerFocus?.(true, agentId);
  try {
    const telemetry = await api(`/api/agents/${encodeURIComponent(agent.id)}/telemetry?limit=60`);
    if (stillCurrent()) {
      state.selectedAgentTelemetry = Array.isArray(telemetry) ? telemetry : [];
      state.selectedAgentTelemetryId = agent.id;
      drawTelemetry(state.selectedAgentTelemetry);
    }
  } catch (error) {
    if (stillCurrent()) toast(error.message, "error");
  }
}

function miningStateLabel(value) {
  return {
    running: "进程运行 · 上报有算力",
    active: "进程运行 · 上报有算力",
    degraded: "部分矿工运行",
    starting: "正在启动",
    stopping: "正在停止",
    stopped: "未挖矿",
    inactive: "未挖矿",
    failed: "运行失败",
    error: "运行异常",
    stale: "状态残留",
    process_conflict: "矿工进程异常",
    offline: "设备离线/状态未确认",
    not_configured: "未配置",
    unconfirmed: "状态异常/未确认",
    unknown: "状态未知",
    running_no_stats: "进程运行 · 统计待确认",
    running_attention: "进程运行 · 状态待确认",
    running_zero_hashrate: "进程运行 · 上报暂无算力",
    running_partial_hashrate: "部分矿工算力待确认",
  }[String(value || "unknown").toLowerCase()] || "状态未知";
}

function miningStateClass(value) {
  const stateValue = String(value || "unknown").toLowerCase();
  if (stateValue === "process_conflict") return "danger";
  if (["running", "active"].includes(stateValue)) return "";
  if (["degraded", "starting", "stopping", "failed", "error", "stale", "unconfirmed", "running_no_stats", "running_attention", "running_zero_hashrate", "running_partial_hashrate"].includes(stateValue)) return "warning";
  return "disabled";
}

function miningDisplayState(status, agent = null) {
  const rawState = String(status?.state || status?.service_state || "unknown").toLowerCase();
  const runningRoles = Array.isArray(status?.running_roles)
    ? status.running_roles.filter((role) => ["primary", "secondary"].includes(String(role)))
    : [];
  const degraded = status?.degraded === true && runningRoles.length > 0;
  if (!degraded && ["stale", "error"].includes(rawState) && status?.process_verified === false
      && String(status.process_error || "").split("; ").some(reason => [
        "managed miner identity is ambiguous",
        "managed miner PID creation time does not match",
        "managed miner process command line does not match",
        "previous managed miner API is still listening",
      ].includes(reason.replace(/^(primary|secondary): /, "")))) {
    return "process_conflict";
  }
  if (!["running", "active"].includes(rawState) && !degraded) return rawState;
  const processError = String(status?.process_error || "").trim();
  const reportedError = String(status?.error || "").trim();
  if (!degraded && (status?.process_verified === false || processError)) return "stale";
  if (!degraded && reportedError && !miningProcessIsConfirmed(status, agent)) return "unconfirmed";
  const checkedAt = Date.parse(status?.checked_at);
  const statsAt = Date.parse(status?.stats_updated_at);
  const bootAt = Date.parse(agent?.metrics?.boot_time);
  const controllerHeartbeatAt = Date.parse(agent?.last_seen);
  // A current controller heartbeat cannot make a cached miner sample current.
  // Require the heartbeat itself and the sample collected for that heartbeat
  // to be recent and mutually close; this fails closed after a reboot or when
  // the Agent keeps heartbeating with an old miner snapshot.
  const controllerHeartbeatIsFresh = agent?.status === "online"
    && Number.isFinite(controllerHeartbeatAt)
    && Math.abs(Date.now() - controllerHeartbeatAt) <= 120000;
  const statsAreFresh = Number.isFinite(checkedAt)
    && Number.isFinite(statsAt)
    && controllerHeartbeatIsFresh
    && Math.abs(controllerHeartbeatAt - checkedAt) <= 60000
    && statsAt <= checkedAt + 30000
    && checkedAt - statsAt <= 30000
    && (!Number.isFinite(bootAt) || statsAt >= bootAt);
  const declaredStats = String(status?.stats_state || "");
  const processConfirmed = miningProcessIsConfirmed(status, agent);
  if (!degraded && status?.process_verified === true && !processConfirmed) return "unconfirmed";
  if (!degraded && processConfirmed) {
    if (reportedError && (!declaredStats || declaredStats === "fresh")) return "running_attention";
    if (!statsAreFresh || (declaredStats && declaredStats !== "fresh")) return "running_no_stats";
  }
  if (declaredStats && declaredStats !== "fresh") return "unconfirmed";
  if (!statsAreFresh) return "unconfirmed";
  if (degraded) return "degraded";
  const details = miningHashrateDetails(status);
  const rates = details.map((detail) => miningHashrateDetailIsFresh(status, detail, agent)
    ? hashrateToHps(miningHashrateObservedValue(detail.hashrate), detail.hashrate_unit || status.hashrate_unit) : null);
  if (!rates.length || rates.every((rate) => rate === null)) return "running_no_stats";
  if (rates.every((rate) => rate === 0)) return "running_zero_hashrate";
  if (rates.some((rate) => rate === null || rate === 0)) return "running_partial_hashrate";
  return rawState;
}

const HASHRATE_UNITS = ["H/s", "kH/s", "MH/s", "GH/s", "TH/s", "PH/s", "EH/s"];

function formatHashrateAmount(value, unit = "H/s") {
  if (!hasHashrateAmount(value)) return "—";
  let amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return "—";
  const normalizedUnit = String(unit || "H/s").replaceAll(" ", "").toLowerCase();
  let unitIndex = HASHRATE_UNITS.findIndex((candidate) => candidate.toLowerCase() === normalizedUnit);
  if (unitIndex < 0) {
    return `${new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 }).format(amount)} ${unit || "H/s"}`;
  }
  while (
    unitIndex < HASHRATE_UNITS.length - 1
    && (amount >= 1000 || Number(amount.toFixed(2)) >= 1000)
  ) {
    amount /= 1000;
    unitIndex += 1;
  }
  return `${new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 }).format(amount)} ${HASHRATE_UNITS[unitIndex]}`;
}

function formatHashrate(value, unit = "H/s") {
  if (value == null || value === "") return "—";
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const parts = [
      ["主挖", value.primary],
      ["副挖", value.secondary],
    ].filter(([, amount]) => amount != null && Number.isFinite(Number(amount)));
    if (parts.length) return parts.map(([label, amount]) => `${label} ${formatHashrateAmount(amount, unit)}`).join(" · ");
    const total = value.total ?? value.total_hashrate;
    return total != null ? formatHashrateAmount(total, unit) : "—";
  }
  return formatHashrateAmount(value, unit);
}

function miningHashrateMarkup(status, agent = null) {
  const details = miningHashrateDetails(status);
  if (!details.length) {
    return `<strong>${escapeHtml(formatHashrate(status.hashrate, status.hashrate_unit))}</strong>`;
  }
  const rows = details.map((detail, index) => {
    const fresh = miningHashrateDetailIsFresh(status, detail, agent);
    const rate = fresh ? miningHashrateObservedValue(detail.hashrate) : null;
    const sourceRole = miningHashrateRole(detail, index);
    const role = sourceRole === "primary" ? "主挖" : sourceRole === "secondary" ? "副挖" : "算法";
    const identity = [detail.coin, detail.algorithm].filter(Boolean).join(" · ") || role;
    const pool = detail.pool_url || "矿池未上报";
    const shares = fresh && detail.shares && typeof detail.shares === "object" ? detail.shares : null;
    const proofs = fresh && detail.proofs && typeof detail.proofs === "object" ? detail.proofs : null;
    const shareLabel = shares
      ? (Object.prototype.hasOwnProperty.call(shares, "stale")
        ? `Pool A/R(St) ${shares.accepted ?? "—"}/${shares.rejected ?? "—"}(${shares.stale ?? "—"})`
        : `Share 接受 ${shares.accepted ?? "—"} · 拒绝 ${shares.rejected ?? "—"}`)
      : "Share 尚未上报";
    const proofLabel = proofs
      ? `Proof S/R/D ${proofs.s ?? "—"}/${proofs.r ?? "—"}/${proofs.d ?? "—"}`
      : "";
    const counters = [proofLabel, shareLabel].filter(Boolean).join(" · ");
    return `<div class="mining-hashrate-row">
      <div class="mining-hashrate-copy"><b>${escapeHtml(identity)}</b><small>${escapeHtml(role)} · ${escapeHtml(pool)}</small><small>${escapeHtml(counters)}</small></div>
      <strong>${escapeHtml(rate !== null ? formatHashrateAmount(rate, detail.hashrate_unit || status.hashrate_unit) : "--")}</strong>
    </div>`;
  }).join("");
  return `<div class="mining-hashrate-list">${rows}</div>`;
}

function miningShareLabel(status, confirmedRunning) {
  if (!confirmedRunning) return "—";
  const counterLabel = (shares) => {
    if (!shares || typeof shares !== "object") return "";
    const values = [
      `接受 ${shares.accepted ?? "—"}`,
      `拒绝 ${shares.rejected ?? "—"}`,
    ];
    if (Object.prototype.hasOwnProperty.call(shares, "stale")) {
      values.push(`过期 ${shares.stale ?? "—"}`);
    }
    return values.join(" · ");
  };
  const aggregate = counterLabel(status?.shares);
  if (aggregate) return aggregate;

  const details = Array.isArray(status?.hashrate_details)
    ? status.hashrate_details.filter((detail) => detail && typeof detail === "object")
    : [];
  const seen = new Set();
  const roleCounters = [];
  for (const detail of details) {
    const role = detail.role === "primary"
      ? "主挖"
      : detail.role === "secondary" ? "副挖" : "";
    const counters = counterLabel(detail.shares);
    if (!role || !counters || seen.has(role)) continue;
    seen.add(role);
    roleCounters.push(`${role} ${counters}`);
  }
  return roleCounters.length ? roleCounters.join("；") : "—";
}

function miningProcessLabel(process, minerType = "") {
  if (!process || typeof process !== "object") return "未配置";
  const profile = String(process.miner_profile || process.profile || "未知模板").trim();
  const minerPackage = process.miner_package;
  const packageLabel = minerPackage && typeof minerPackage === "object"
    ? [minerPackage.name, minerPackage.version].filter(Boolean).join(" ")
    : "设备已有软件";
  if (process.miner_type === "hiveos" || minerType === "hiveos" || profile === "hiveos-custom.v1") {
    return minerPackage && typeof minerPackage === "object" ? packageLabel || "软件包名称未上报" : "软件包名称未上报";
  }
  if (profile.toLowerCase() === "default") return packageLabel;
  return `${profile} · ${packageLabel}`;
}

function agentSupervisionLabel(agent, inventory) {
  if (agent.status !== "online") return "设备离线 · 状态未确认";
  const supervision = inventory.agent_supervision;
  if (!supervision || typeof supervision !== "object") {
    return "未上报监管信息";
  }
  const serviceName = supervision.service_name || "systemd Watchdog";
  const state = String(supervision.state || "unavailable").toLowerCase();
  const labels = {
    ready: "运行中",
    repair_pending: "正在配置",
    misconfigured: "配置异常",
    unavailable: "不可用",
    unsupported: "当前系统不支持",
    disabled: "未启用",
  };
  return `${serviceName} · ${labels[state] || "状态未知"}`;
}

function miningStatusMarkup(agent) {
  const inventory = agent.inventory && typeof agent.inventory === "object" ? agent.inventory : {};
  const status = miningStatusForAgent(agent);
  if (!status || typeof status !== "object") {
    return `<div class="mining-status-card unavailable"><div><span class="status-pill disabled">尚未上报</span><p>当前 Agent 未提供挖矿状态。升级并启动新版 Agent 后，这里会显示服务、飞行表与算力数据。</p></div><button class="btn btn-secondary btn-small" type="button" data-refresh-mining>刷新状态</button></div>`;
  }
  const isOnline = agent.status === "online";
  const stateValue = !isOnline
    ? "offline"
    : status.configured === false ? "not_configured" : miningDisplayState(status, agent);
  const stateClass = miningStateClass(stateValue);
  const confirmedRunning = isOnline && ["running", "active", "degraded", "running_zero_hashrate", "running_partial_hashrate"].includes(stateValue);
  const supervision = agentSupervisionLabel(agent, inventory);
  const flight = status.flight_sheet_name || status.flight_sheet_id || "未应用飞行表";
  const shares = miningShareLabel(status, confirmedRunning);
  const runtimeLabel = ["running_no_stats", "running_attention"].includes(stateValue)
    ? miningControlPresentation(agent, status, stateValue).label : miningStateLabel(stateValue);
  const hashrateMarkup = confirmedRunning
    ? miningHashrateMarkup(status, agent)
    : '<span class="device-hashrate-empty">—</span>';
  const updatedAt = status.stats_updated_at || status.checked_at || status.applied_at;
  const statusError = [...new Set([
    !isOnline ? "设备当前离线；下列配置来自最后一次心跳，运行状态与算力不再可信。" : null,
    ...miningStatusErrorMessages(status),
  ].filter(Boolean).map(String))].join("；");
  return `<div class="mining-status-card">
    <div class="mining-status-head"><div><span class="status-pill ${stateClass}">${escapeHtml(runtimeLabel)}</span><strong>${escapeHtml(flight)}</strong></div><button class="btn btn-secondary btn-small" type="button" data-refresh-mining>刷新状态</button></div>
    <div class="mining-detail-grid">
      <div><span>监管服务</span><strong>${escapeHtml(supervision)}</strong></div>
      <div><span>Worker</span><strong>${escapeHtml(status.worker_name || "—")}</strong></div>
      <div class="mining-hashrate-panel"><span>分项算力</span>${hashrateMarkup}</div>
      <div><span>Share</span><strong>${escapeHtml(shares)}</strong></div>
      <div><span>统计状态</span><strong>${escapeHtml(miningStatisticsLabel(status, agent))}</strong></div>
      <div><span>主挖</span><strong>${escapeHtml(miningProcessLabel(status.primary, status.miner_type))}</strong></div>
      <div><span>副挖</span><strong>${escapeHtml(status.secondary ? miningProcessLabel(status.secondary) : "未启用")}</strong></div>
    </div>
    ${updatedAt ? `<small class="mining-updated">状态更新时间：${escapeHtml(formatTime(updatedAt, false))}</small>` : ""}
    ${statusError ? `<div class="mining-error">${escapeHtml(statusError)}</div>` : ""}
  </div>`;
}

async function refreshAgentStatus() {
  const agentId = state.selectedAgent?.id;
  if (!agentId) return;
  const authEpoch = state.authEpoch;
  const stillCurrent = () => state.authEpoch === authEpoch && state.selectedAgent?.id === agentId;
  const button = $("[data-refresh-mining]", $("#drawerContent"));
  if (button) button.disabled = true;
  try {
    const updated = await api(`/api/agents/${encodeURIComponent(agentId)}`);
    if (!stillCurrent()) return;
    state.agents = state.agents.map((agent) => agent.id === agentId ? updated : agent);
    state.selectedAgent = updated;
    refreshSelectedAgentDrawer(true);
    renderDevices();
    toast("挖矿状态已刷新");
  } catch (error) {
    if (!stillCurrent()) return;
    toast(error.message, "error");
  } finally {
    if (stillCurrent() && button?.isConnected) button.disabled = false;
  }
}

async function saveAgentDetails(event) {
  event.preventDefault();
  const agent = state.selectedAgent;
  if (!agent || state.user?.role !== "admin") return;
  const authEpoch = state.authEpoch;
  const stillCurrent = () => state.authEpoch === authEpoch && state.selectedAgent?.id === agent.id;
  const name = $("#agentDisplayName").value.trim();
  if (!name) return;
  const button = $("#saveAgentDetailsButton");
  if (button.disabled) return;
  button.disabled = true;
  try {
    const updated = await api(`/api/agents/${encodeURIComponent(agent.id)}`, { method: "PATCH", body: { name } });
    if (!stillCurrent()) return;
    state.agents = state.agents.map((item) => item.id === agent.id ? updated : item);
    state.selectedAgent = updated;
    const currentName = $("#agentDisplayName")?.value;
    refreshSelectedAgentDrawer(currentName !== undefined && currentName.trim() !== name);
    renderDevices();
    toast("设备名称已保存");
  } catch (error) {
    if (!stillCurrent()) return;
    toast(error.message, "error");
  } finally {
    if (stillCurrent() && button.isConnected) button.disabled = false;
  }
}

function agentVersionAtLeast(version, minimum) {
  const match = String(version || "").match(/^(\d+)\.(\d+)\.(\d+)(?:\D|$)/);
  if (!match) return false;
  const current = match.slice(1).map(Number);
  for (let index = 0; index < minimum.length; index += 1) {
    if (current[index] !== minimum[index]) return current[index] > minimum[index];
  }
  return true;
}

function agentSupportsMinerLogs(version) {
  return agentVersionAtLeast(version, [0, 5, 1]);
}

function agentSupportsMiningControl(version) {
  return agentVersionAtLeast(version, [0, 5, 2]);
}

async function cancelMinerLogCommand(commandId) {
  if (!commandId) return;
  try {
    await api(`/api/commands/${encodeURIComponent(commandId)}/cancel`, { method: "POST" });
  } catch (_) {
    // The Agent may have already claimed or finished the command.
  }
}

function minerCacheContextCurrent(run, token) {
  return state.minerCacheCleanup === run
    && state.minerCacheCleanupToken === token
    && state.authEpoch === run.authEpoch
    && state.selectedAgent?.id === run.agentId
    && $("#deviceDrawer")?.classList.contains("open")
    && $("#minerCacheDialog")?.open;
}

function minerCacheReasonText(reason) {
  const known = {
    cache_root_unsafe: "矿工缓存目录无法安全确认",
    unsafe_cache_root: "矿工缓存目录不满足安全清理条件",
    unsafe_cache_lock: "矿工缓存锁不安全，未执行清理",
    cache_busy: "矿工缓存正在被其他任务使用，请稍后重试",
    config_disabled: "设备未启用受管挖矿缓存",
    flight_sheet_unavailable: "当前飞行表无法读取，已停止扫描",
    flight_sheet_invalid: "当前飞行表结构无法确认，已停止扫描",
    runtime_unavailable: "矿工运行记录无法读取，已停止扫描",
    runtime_unsafe: "矿工运行状态无法安全确认",
    scan_unavailable: "设备无法完成安全扫描",
    scan_limit_exceeded: "缓存条目超过安全扫描上限，未生成清理计划",
    scan_timeout: "安全扫描超时，未生成清理计划",
    session_unclassified: "旧运行会话中有无法确认的条目，未生成清理计划",
    cleanup_unavailable: "设备无法执行安全清理",
    cleanup_timeout: "清理超时，后续文件已保留",
    scan_changed: "设备状态在扫描后变化，请重新扫描",
    current_flight_unknown: "当前飞行表的矿工引用尚未确认",
    active_process_unknown: "运行中的矿工引用尚未确认",
    installation_in_progress: "正在安装矿工软件，请稍后重试",
    cleanup_residue_retained: "旧清理残留已保留，不影响其他已确认旧包的清理",
    stale_scan: "扫描快照已变化，请重新扫描",
    reference_changed: "矿工引用在扫描后发生变化",
    directory_changed: "缓存目录在扫描后发生变化",
    in_use: "软件仍在使用，已保留",
    unsafe_entry: "目录安全性无法确认，已保留",
    permission_denied: "设备权限不足，未删除",
    deletion_failed: "删除未完成，已保留",
    unsafe_link: "目录含链接，已保留",
    unsafe_reparse: "目录含重解析点，已保留",
    invalid_marker: "包标记不完整，已保留",
    content_changed: "文件内容已变化，已保留",
    unknown_entry: "目录内容无法分类，已保留",
    unreadable: "无法读取，已保留",
    external_reference: "存在外部引用，已保留",
    unsupported_layout: "缓存布局不支持安全清理",
    current_primary: "当前主挖使用，已保留",
    current_secondary: "当前副挖使用，已保留",
    active_process: "正在运行，已保留",
    active_session: "运行会话使用，已保留",
    unknown_reference: "引用无法确认，已保留",
  };
  return known[String(reason || "")] || (reason ? `设备拒绝清理（${String(reason).slice(0, 64)}）` : "设备未提供可确认的原因");
}

function minerCacheKindLabel(kind) {
  return kind === "hiveos_session_payload" ? "旧运行副本" : "旧软件包";
}

function minerCacheByteText(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? formatBytes(value) : "未上报";
}

function renderMinerCacheCleanup() {
  const run = state.minerCacheCleanup;
  if (!run || !$("#minerCacheDialog")?.open) return;
  const scan = run.scan;
  const result = run.result;
  const busy = ["scanning", "cleaning"].includes(run.phase);
  const candidates = Array.isArray(scan?.candidates) ? scan.candidates : [];
  const protectedItems = Array.isArray(scan?.protected) ? scan.protected : [];
  const unclassified = Array.isArray(scan?.unclassified) ? scan.unclassified : [];
  const titles = {
    scanning: "正在扫描旧矿工缓存",
    ready: scan?.can_cleanup === false ? "当前无法安全清理" : candidates.length ? "扫描完成，等待确认" : "没有可安全清理的旧矿工文件",
    cleaning: "正在清理扫描确认的旧矿工文件",
    succeeded: "清理完成",
    stale: "扫描已过期，请重新扫描",
    partial: "仅完成部分清理",
    error: "本次清理未完成",
  };
  const details = run.phase === "scanning" ? "扫描只检查 Agent 管理的矿工缓存，不会停矿或删除文件。"
    : run.phase === "cleaning" ? "Agent 正在重新核验扫描指纹与当前矿工引用。"
    : run.phase === "ready" && scan?.can_cleanup === false ? minerCacheReasonText(scan.reason)
    : run.phase === "ready" ? "仅下方可清理列表会作为本次清理候选；当前使用的软件始终保留。"
    : run.message || "请查看下方结果。";
  const summary = $("#minerCacheSummary");
  summary.className = `miner-cache-summary ${["stale", "partial", "error"].includes(run.phase) || scan?.can_cleanup === false ? "warning" : ""}`;
  summary.innerHTML = `${busy ? '<span class="spinner-dot"></span>' : ""}<div><strong>${escapeHtml(titles[run.phase] || "准备扫描")}</strong><small>${escapeHtml(details)}</small></div>`;
  const scanFree = scan?.disk?.free_bytes;
  const actualDelta = result?.disk?.free_bytes_delta;
  const beforeFree = result?.disk?.free_bytes_before ?? scanFree;
  const afterFree = result?.disk?.free_bytes_after;
  const deltaText = typeof actualDelta === "number" && Number.isFinite(actualDelta)
    ? actualDelta < 0 ? `包缓存文件系统实测可用空间减少 ${formatBytes(-actualDelta)}` : `包缓存文件系统实测可用空间增加 ${formatBytes(actualDelta)}`
    : "包缓存文件系统未取得可靠的空闲空间变化";
  const resultFilesystemsMeasured = Array.isArray(result?.disk?.filesystems);
  const perFilesystem = resultFilesystemsMeasured ? result.disk.filesystems
    : Array.isArray(scan?.disk?.filesystems) ? scan.disk.filesystems : [];
  const sessionFilesystems = perFilesystem.filter((item) => item?.scope === "hiveos_session_payload");
  const sessionDiskRows = sessionFilesystems.map((item, index) => {
    const priorOnly = Boolean(result) && !resultFilesystemsMeasured;
    const measuredDelta = item.free_bytes_delta;
    const detail = priorOnly ? "任务未取得该文件系统清理后的实测值"
      : result ? typeof measuredDelta === "number" && Number.isFinite(measuredDelta)
        ? measuredDelta < 0 ? `该文件系统实测可用减少 ${formatBytes(-measuredDelta)}` : `该文件系统实测可用增加 ${formatBytes(measuredDelta)}`
        : "该文件系统未取得可靠空闲变化" : "扫描时该文件系统可用空间";
    const label = priorOnly ? "扫描时可用 · 清理后未测" : result ? "清理后可用" : "扫描时可用";
    return `<div class="miner-cache-filesystem"><span>旧运行副本文件系统 ${index + 1} · ${label}</span><strong>${escapeHtml(minerCacheByteText(priorOnly ? item.free_bytes : result ? item.free_bytes_after : item.free_bytes))}</strong><small>${escapeHtml(detail)}；未绑定概览根分区</small></div>`;
  }).join("");
  $("#minerCacheDisk").innerHTML = `<div><span>软件包缓存文件系统 · 扫描时可用</span><strong>${escapeHtml(minerCacheByteText(beforeFree))}</strong><small>清理任务实测；不代表概览根分区/C:</small></div><div><span>${result ? "软件包缓存文件系统 · 清理后可用" : "可清理文件体积（估算）"}</span><strong>${escapeHtml(result ? minerCacheByteText(afterFree) : scan ? formatBytes(scan.candidate_logical_bytes) : "—")}</strong><small>${escapeHtml(result ? deltaText : "跨候选文件长度合计，不等于实际可用空间")}</small></div>${sessionDiskRows}`;
  const deletedIds = new Set(Array.isArray(result?.deleted) ? result.deleted.map((item) => item.candidate_id) : []);
  const skippedIds = new Set(Array.isArray(result?.skipped) ? result.skipped.map((item) => item.candidate_id) : []);
  const failedIds = new Set(Array.isArray(result?.failed) ? result.failed.map((item) => item.candidate_id) : []);
  $("#minerCacheCandidates").innerHTML = candidates.length
    ? candidates.map((item) => {
      const outcome = deletedIds.has(item.candidate_id) ? "已清理"
        : failedIds.has(item.candidate_id) ? "清理失败"
        : skippedIds.has(item.candidate_id) ? "已保留"
        : result ? "未清理" : "等待确认";
      const outcomeClass = deletedIds.has(item.candidate_id) ? "is-cleaned"
        : failedIds.has(item.candidate_id) ? "is-failed" : "is-kept";
      return `<div class="miner-cache-item"><strong>${escapeHtml(item.name)} · ${escapeHtml(item.version || "版本未知")}</strong><span>${escapeHtml(formatBytes(item.logical_bytes))}</span><small>${escapeHtml(minerCacheKindLabel(item.kind))}${item.package_id ? ` · 包 ${escapeHtml(item.package_id)}` : ""} · ${Number(item.file_count)} 个文件</small><small class="miner-cache-candidate-state ${outcomeClass}">${escapeHtml(outcome)}</small></div>`;
    }).join("")
    : '<div class="miner-cache-empty">没有可安全清理的旧矿工文件</div>';
  $("#minerCacheProtected").innerHTML = protectedItems.length
    ? protectedItems.map((item) => `<div class="miner-cache-item"><strong>${escapeHtml(item.package_id || item.entry_id)}</strong><span>${escapeHtml(item.version || "版本未知")}</span><small>${escapeHtml(minerCacheKindLabel(item.kind))} · ${escapeHtml(minerCacheReasonText(item.reason))}</small></div>`).join("")
    : '<div class="miner-cache-empty">本次扫描没有列出当前受保护包</div>';
  $("#minerCacheUnclassified").innerHTML = unclassified.length
    ? unclassified.map((item) => `<div class="miner-cache-item"><strong>${escapeHtml(item.entry_id || "未命名会话条目")}</strong><small>${escapeHtml(minerCacheKindLabel(item.kind))} · ${escapeHtml(minerCacheReasonText(item.reason))}</small></div>`).join("")
    : '<div class="miner-cache-empty">没有未归类条目</div>';
  const resultBox = $("#minerCacheResult");
  resultBox.className = `miner-cache-result ${["stale", "partial", "error"].includes(run.phase) ? "warning" : ""}`;
  if (result) {
    const deleted = Array.isArray(result.deleted) ? result.deleted : [];
    const skipped = Array.isArray(result.skipped) ? result.skipped : [];
    const failed = Array.isArray(result.failed) ? result.failed : [];
    const candidateById = new Map(candidates.map((item) => [item.candidate_id, item]));
    resultBox.innerHTML = `<strong>${escapeHtml(run.phase === "succeeded" ? "本次旧矿工文件清理完成" : "本次清理未全部完成")}</strong><span>完整删除 ${deleted.length} 项旧矿工文件；删除文件体积 ${escapeHtml(formatBytes(result.logical_bytes_removed))}（逻辑大小，不代表空闲空间增量）。</span>${skipped.map((item) => `<span>保留 ${escapeHtml(minerCacheKindLabel(item.kind))} ${escapeHtml(candidateById.get(item.candidate_id)?.name || "旧矿工文件")}：${escapeHtml(minerCacheReasonText(item.reason))}</span>`).join("")}${failed.map((item) => `<span>失败 ${escapeHtml(minerCacheKindLabel(item.kind))} ${escapeHtml(candidateById.get(item.candidate_id)?.name || "旧矿工文件")}：${escapeHtml(minerCacheReasonText(item.reason))}</span>`).join("")}`;
  } else resultBox.textContent = "";
  $("#minerCacheError").textContent = run.error || "";
  $("#rescanMinerCacheButton").disabled = busy;
  const confirm = $("#confirmMinerCacheCleanupButton");
  confirm.disabled = run.phase !== "ready" || scan?.can_cleanup !== true || !candidates.length || !/^[0-9a-f]{64}$/.test(String(scan?.scan_fingerprint || ""));
  confirm.textContent = run.phase === "cleaning" ? "正在清理…" : "确认清理旧矿工文件";
}

async function waitForMinerCacheCommand(commandId, agentId, action, run, token, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!minerCacheContextCurrent(run, token)) return null;
    const command = await api(`/api/commands/${encodeURIComponent(commandId)}`);
    if (!minerCacheContextCurrent(run, token)) return null;
    if (command.id !== commandId || command.agent_id !== agentId || command.action !== action) {
      throw new Error("任务与当前设备不匹配，已停止展示结果");
    }
    if (["succeeded", "failed", "cancelled", "expired"].includes(command.status)) return command;
    await new Promise((resolve) => window.setTimeout(resolve, 1_000));
  }
  throw new Error("等待 Agent 返回超时；任务可能仍在执行，请稍后查看操作记录");
}

async function scanMinerCache() {
  const run = state.minerCacheCleanup;
  if (!run || !minerCacheContextCurrent(run, state.minerCacheCleanupToken)) return;
  const token = ++state.minerCacheCleanupToken;
  run.phase = "scanning"; run.scan = null; run.scanCommandId = null; run.result = null; run.error = ""; run.message = "";
  renderMinerCacheCleanup();
  try {
    const queued = await api(`/api/agents/${encodeURIComponent(run.agentId)}/commands`, {
      method: "POST", body: { action: MINER_CACHE_SCAN_ACTION, payload: {} },
    });
    if (!minerCacheContextCurrent(run, token)) return;
    if (queued.agent_id !== run.agentId || queued.action !== MINER_CACHE_SCAN_ACTION || !queued.id) throw new Error("扫描任务与当前设备不匹配");
    run.scanCommandId = queued.id;
    const command = await waitForMinerCacheCommand(queued.id, run.agentId, MINER_CACHE_SCAN_ACTION, run, token, 120_000);
    if (!command || !minerCacheContextCurrent(run, token)) return;
    const scan = command.result;
    if (!["succeeded", "failed"].includes(command.status)
      || !scan || scan.schema_version !== 1 || !Array.isArray(scan.candidates)
      || !Array.isArray(scan.protected) || !Array.isArray(scan.unclassified)
      || (scan.can_cleanup === true && !/^[0-9a-f]{64}$/.test(String(scan.scan_fingerprint || "")))
      || (command.status === "failed" && scan.can_cleanup !== false)) {
      throw new Error("设备未能完成安全扫描，请检查 Agent 状态后重试");
    }
    run.scan = scan;
    run.scanCompletedAt = command.finished_at;
    run.phase = "ready";
  } catch (error) {
    if (!minerCacheContextCurrent(run, token)) return;
    run.phase = "error"; run.error = error.message; run.message = "扫描失败，尚未清理任何矿工软件。";
  }
  renderMinerCacheCleanup();
}

async function openMinerCacheCleanup() {
  const agent = state.selectedAgent;
  const role = state.user?.role;
  if (!["admin", "operator"].includes(role)) return;
  const reason = minerCacheUnavailableReason(agent, deviceRuntimePreparationReason(agent));
  if (reason) { toast(reason, "error"); return; }
  state.minerCacheCleanupToken += 1;
  state.minerCacheCleanup = {
    agentId: agent.id, agentName: agent.name, authEpoch: state.authEpoch,
    phase: "scanning", scan: null, scanCommandId: null, result: null, error: "", message: "",
  };
  $("#minerCacheDialog").showModal();
  await scanMinerCache();
}

function closeMinerCacheCleanup() {
  if (state.minerCacheCleanup?.phase === "cleaning") {
    toast("清理命令仍可能在设备上执行；可在操作记录中查看结果");
  }
  state.minerCacheCleanupToken += 1;
  state.minerCacheCleanup = null;
  if ($("#minerCacheDialog")?.open) $("#minerCacheDialog").close();
}

async function cleanupMinerCache(event) {
  event.preventDefault();
  const run = state.minerCacheCleanup;
  if (!run || !minerCacheContextCurrent(run, state.minerCacheCleanupToken) || run.phase !== "ready") return;
  const latest = state.agents.find((item) => item.id === run.agentId) || state.selectedAgent;
  const reason = minerCacheUnavailableReason(latest, deviceRuntimePreparationReason(latest));
  if (reason) { run.error = reason; renderMinerCacheCleanup(); return; }
  const scan = run.scan;
  if (!scan || scan.can_cleanup !== true || !scan.candidates?.length || !run.scanCommandId || !/^[0-9a-f]{64}$/.test(String(scan.scan_fingerprint || ""))) return;
  const fingerprint = scan.scan_fingerprint;
  const token = ++state.minerCacheCleanupToken;
  run.phase = "cleaning"; run.error = ""; run.result = null; run.message = "";
  renderMinerCacheCleanup();
  try {
    const queued = await api(`/api/agents/${encodeURIComponent(run.agentId)}/commands`, {
      method: "POST", body: { action: MINER_CACHE_CLEANUP_ACTION, payload: { scan_fingerprint: fingerprint } },
    });
    if (!minerCacheContextCurrent(run, token)) return;
    if (queued.agent_id !== run.agentId || queued.action !== MINER_CACHE_CLEANUP_ACTION || !queued.id || run.scanCommandId === queued.id || run.scan?.scan_fingerprint !== fingerprint) {
      throw new Error("清理任务与本次设备扫描不匹配");
    }
    const command = await waitForMinerCacheCommand(queued.id, run.agentId, MINER_CACHE_CLEANUP_ACTION, run, token, 300_000);
    if (!command || !minerCacheContextCurrent(run, token)) return;
    const result = command.result && typeof command.result === "object" ? command.result : null;
    if (result?.requested_scan_fingerprint && result.requested_scan_fingerprint !== fingerprint) throw new Error("设备返回的扫描指纹不匹配");
    run.result = result?.schema_version === 1 ? result : null;
    run.phase = command.status === "succeeded" && result?.state === "succeeded" ? "succeeded"
      : result?.state === "stale_scan" ? "stale"
      : result?.state === "partial" ? "partial" : "error";
    run.message = run.phase === "stale" ? "设备内容已变化，请重新扫描后再确认。"
      : run.phase === "partial" ? "部分旧包未能安全清理，已保留失败项。"
      : run.phase === "error" ? "设备未能完成清理；请查看失败项后重扫。" : "当前使用中的矿工软件与飞行表保持不变。";
    renderMinerCacheCleanup();
    try {
      const updated = await api(`/api/agents/${encodeURIComponent(run.agentId)}`);
      if (minerCacheContextCurrent(run, token) && updated.id === run.agentId) {
        state.agents = state.agents.map((item) => item.id === run.agentId ? updated : item);
        state.selectedAgent = updated;
        refreshSelectedAgentDrawer(false);
        renderDevices();
      }
    } catch { /* The measured result stays visible even if heartbeat refresh is late. */ }
  } catch (error) {
    if (!minerCacheContextCurrent(run, token)) return;
    run.phase = "error"; run.error = error.message;
    run.message = "没有确认清理完成；请重新扫描或查看操作记录。";
    renderMinerCacheCleanup();
  }
}

function agentSupportsMiningResidueRepair(agent) {
  const capabilities = Array.isArray(agent?.capabilities) ? agent.capabilities : [];
  return capabilities.includes(MINING_RESIDUE_REPAIR_CAPABILITY)
    && capabilities.includes(MINING_RESIDUE_SELECTIVE_CAPABILITY);
}

function agentSupportsExplicitResidueCandidate(agent) {
  const capabilities = Array.isArray(agent?.capabilities) ? agent.capabilities : [];
  return capabilities.includes(MINING_RESIDUE_EXPLICIT_CANDIDATE_CAPABILITY);
}

function miningResidueRoleLabel(role) {
  return {
    legacy: "单进程 / 旧运行位",
    primary: "第一矿工进程",
    secondary: "第二矿工进程",
  }[String(role || "")] || String(role || "未知运行位");
}

function miningResidueStatusLabel(status) {
  return {
    no_record: "没有旧运行记录",
    verified_process: "已确认当前矿工",
    exact_replacement: "已确认替代矿工",
    orphan_record: "仅剩旧运行记录",
    preboot_record: "上次开机的旧记录",
    ambiguous: "身份不明确，禁止自动清理",
  }[String(status || "")] || String(status || "状态未知");
}

function miningResidueReasonMessage(reason, hasManualCandidate = false) {
  const text = String(reason || "");
  const exact = {
    "no managed miner process record": "该运行位没有 Agent 管理的矿工记录。",
    "recorded PID identity is verified": "PID、程序路径、创建时间和完整启动参数均已确认。",
    "managed miner record predates the current host boot": "记录来自本次开机之前，不会按旧 PID 结束任何进程。",
    "managed miner identity is ambiguous": "无法唯一证明实际矿工身份，因此不会自动结束进程。",
    "same-name process is not an exact replacement": hasManualCandidate
      ? "发现唯一同名矿工，但其完整启动参数与旧记录不一致；只有你勾选确认后才会进行清理。"
      : "发现同名矿工，但本次扫描未提供可复核的唯一候选，不能人工清理；请重新扫描或更新 Agent。",
  };
  if (exact[text]) return exact[text];
  if (text.includes("exact replacement")) return "找到了唯一且启动参数完全一致的替代矿工，可以安全接管或停止。";
  if (text.includes("complete argv fingerprint")) return "实际进程的完整启动参数与旧记录不一致，禁止自动清理。";
  if (text.includes("no process matched")) return "未发现与旧记录完全匹配的矿工进程，可以只删除旧记录。";
  if (text.includes("more than one") || text.includes("multiple")) return "发现多个可能的矿工进程，无法唯一确认，禁止自动清理。";
  return text || "Agent 未提供更多说明。";
}

function miningResidueExplicitCandidateIsSelectable(finding, candidate) {
  const role = String(finding?.role || "");
  const targetFingerprint = String(finding?.target_fingerprint || "");
  const candidateFingerprint = String(candidate?.candidate_fingerprint || "");
  const candidatePid = Number(candidate?.pid);
  return finding?.status === "ambiguous"
    && ["legacy", "primary", "secondary"].includes(role)
    && typeof finding?.miner_type === "string"
    && finding.miner_type.length > 0
    && /^[0-9a-f]{64}$/.test(targetFingerprint)
    && /^[0-9a-f]{64}$/.test(candidateFingerprint)
    && Number.isSafeInteger(candidatePid)
    && candidatePid > 0;
}

function miningResidueFindingMarkup(finding, allowExplicitCandidate) {
  const clearable = finding?.clearable === true;
  const status = String(finding?.status || "unknown");
  const role = String(finding?.role || "");
  const manualCandidates = Array.isArray(finding?.manual_candidates) ? finding.manual_candidates : [];
  // A schema-v3 candidate fingerprint is authoritative for this scan. Do not
  // leave an otherwise valid candidate disabled merely because the heartbeat
  // capability list is stale after an Agent update.
  const manualCandidate = manualCandidates.length === 1
    && miningResidueExplicitCandidateIsSelectable(finding, manualCandidates[0])
    ? manualCandidates[0]
    : null;
  const automaticallySelectable = clearable && ["legacy", "primary", "secondary"].includes(role);
  const selectable = automaticallySelectable || manualCandidate !== null;
  const processText = manualCandidate
    ? `候选 PID ${Number(manualCandidate.pid)}`
    : finding?.verified_pid != null
    ? `确认 PID ${Number(finding.verified_pid)}`
    : finding?.record_pid != null
      ? `记录 PID ${Number(finding.record_pid)}`
      : "无 PID";
  const minerText = [finding?.miner_type, finding?.flight_sheet_id].filter(Boolean).map(String).join(" · ");
  const statusText = manualCandidate ? "已识别矿工，等待人工确认" : miningResidueStatusLabel(status);
  const capabilityNote = manualCandidate && !allowExplicitCandidate
    ? " 当前能力列表尚未同步，但本次扫描已返回可复核的候选指纹。"
    : "";
  const riskText = manualCandidate
    ? `这是风险清理：勾选后，Agent 会再次核验 PID、创建时间、真实路径及受信任矿工目录，再结束该进程。${capabilityNote}`
    : miningResidueReasonMessage(finding?.reason, false);
  const selectionState = automaticallySelectable ? " checked" : selectable ? "" : " disabled";
  const candidateFingerprintAttribute = manualCandidate
    ? ` data-candidate-fingerprint="${escapeHtml(manualCandidate.candidate_fingerprint)}"`
    : "";
  const stateClass = manualCandidate ? "is-manual-candidate" : selectable ? "is-selectable" : status === "ambiguous" ? "is-ambiguous" : "";
  return `<label class="mining-residue-finding ${stateClass}">
    <input type="checkbox" data-mining-residue-target data-role="${escapeHtml(role)}" data-target-fingerprint="${escapeHtml(finding?.target_fingerprint || "")}"${candidateFingerprintAttribute}${selectionState}>
    <span><strong>${escapeHtml(miningResidueRoleLabel(role))}</strong><b>${escapeHtml(statusText)}</b><small>${escapeHtml([processText, minerText].filter(Boolean).join(" · "))}</small><em>${escapeHtml(riskText)}</em></span>
  </label>`;
}

function renderMiningResidueRepair() {
  const repair = state.miningResidueRepair;
  const findings = Array.isArray(repair?.scan?.findings) ? repair.scan.findings : [];
  const busy = ["scanning", "cleaning", "verifying", "restarting"].includes(repair?.phase);
  const phaseCopy = {
    scanning: ["正在安全扫描", "只读取 Agent 管理的固定运行记录和进程身份，不会结束进程。"],
    ready: ["扫描完成", "请选择已自动确认的运行位；如显示唯一同名候选，也可在风险提示下明确选择。"],
    cleaning: ["正在清理已确认的矿工与旧记录", "Agent 会在执行前再次核对扫描指纹；状态变化时会自动中止。"],
    verifying: ["正在复查矿工残留", "只有复查确认三个固定运行位均无旧记录，才会重新启动挖矿。"],
    restarting: ["清理完成，正在重新启动挖矿", "正在重新应用设备上保存的飞行表和控制端保存的 NVML OC。"],
    succeeded: ["修复完成", repair?.message || "矿工状态已经重建。"],
    incomplete: ["只完成了安全部分", repair?.message || "仍有身份不明确的运行位，未自动重启挖矿。"],
    error: ["操作未完成", repair?.message || "请查看错误后重新扫描。"],
  }[repair?.phase] || ["准备扫描", "等待开始。"];

  const summary = $("#miningResidueSummary");
  if (summary) {
    summary.className = `mining-residue-summary ${repair?.phase === "error" || repair?.phase === "incomplete" ? "warning" : ""}`;
    summary.innerHTML = `${busy ? '<span class="spinner-dot"></span>' : ""}<div><strong>${escapeHtml(phaseCopy[0])}</strong><small>${escapeHtml(phaseCopy[1])}</small></div>`;
  }
  const list = $("#miningResidueFindings");
  const scanFingerprint = repair?.scan?.scan_fingerprint || "";
  if (list && (!scanFingerprint || list.dataset.scanFingerprint !== scanFingerprint)) {
    list.dataset.scanFingerprint = scanFingerprint;
    list.innerHTML = findings.length
      ? findings.map((finding) => miningResidueFindingMarkup(finding, repair?.explicitCandidate === true)).join("")
      : `<div class="mining-residue-empty">${repair?.phase === "scanning" ? "等待 Agent 返回扫描结果…" : "尚无扫描结果"}</div>`;
  }
  const confirmHint = $("#miningResidueConfirmHint");
  if (confirmHint) confirmHint.textContent = repair?.agentName ? `请输入“${repair.agentName}”以确认。` : "输入设备名称以确认。";
  const error = $("#miningResidueError");
  if (error) error.textContent = repair?.error || "";
  const rescan = $("#rescanMiningResidueButton");
  if (rescan) rescan.disabled = busy || !repair?.agentId;
  const cleanup = $("#cleanupMiningResidueButton");
  if (cleanup) {
    cleanup.disabled = busy || !repair?.scan || repair?.phase === "succeeded";
    cleanup.textContent = repair?.phase === "cleaning" ? "正在清理…" : repair?.phase === "verifying" ? "正在复查…" : repair?.phase === "restarting" ? "正在重启…" : "确认修复";
  }
  for (const selector of ["#miningResidueConfirmName", "#miningResidueResetSrb", "#miningResidueResetNvml", "#miningResidueRestart"]) {
    const element = $(selector);
    if (element) element.disabled = busy || repair?.phase === "succeeded";
  }
  const close = $("#closeMiningResidueDialogButton");
  if (close) close.disabled = ["cleaning", "verifying", "restarting"].includes(repair?.phase);
}

async function waitForMiningResidueCommand(commandId, token, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const authEpoch = state.authEpoch;
  const agentId = state.miningResidueRepair?.agentId;
  const stillCurrent = () => token === state.miningResidueRepairToken
    && authEpoch === state.authEpoch && state.miningResidueRepair?.agentId === agentId;
  while (Date.now() < deadline) {
    if (!stillCurrent()) throw new Error("修复流程已取消");
    const command = await api(`/api/commands/${encodeURIComponent(commandId)}`);
    if (!stillCurrent()) throw new Error("修复流程已取消");
    if (["succeeded", "failed", "cancelled", "expired"].includes(command.status)) return command;
    await new Promise((resolve) => window.setTimeout(resolve, 1_000));
  }
  throw new Error("等待 Agent 返回超时；任务仍可能在设备上执行，请稍后刷新任务记录");
}

async function scanMiningResidue() {
  const repair = state.miningResidueRepair;
  if (!repair?.agentId) return;
  const token = ++state.miningResidueRepairToken;
  state.miningResidueRepair = { ...repair, phase: "scanning", scan: null, error: "", message: "" };
  renderMiningResidueRepair();
  let queued = null;
  try {
    queued = await api(`/api/agents/${encodeURIComponent(repair.agentId)}/commands`, {
      method: "POST",
      body: { action: "scan_mining_residue.v1", payload: {} },
    });
    if (token !== state.miningResidueRepairToken) return;
    state.miningResidueRepair.commandId = queued.id;
    const command = await waitForMiningResidueCommand(queued.id, token, 120_000);
    if (command.status !== "succeeded") throw new Error(commandErrorMessage(command));
    const scan = command.result;
    if (!scan || !/^[0-9a-f]{64}$/.test(String(scan.scan_fingerprint || "")) || !Array.isArray(scan.findings)) {
      throw new Error("Agent 返回的矿工残留扫描结果无效");
    }
    state.miningResidueRepair = { ...state.miningResidueRepair, phase: "ready", scan, commandId: null, error: "" };
  } catch (error) {
    if (token !== state.miningResidueRepairToken) return;
    state.miningResidueRepair = { ...state.miningResidueRepair, phase: "error", commandId: null, error: error.message, message: "扫描失败，未对矿工进程或 OC 做任何更改。" };
  }
  renderMiningResidueRepair();
}

async function openMiningResidueRepair() {
  const agent = state.selectedAgent;
  if (!agent || agent.status !== "online" || !agentSupportsMiningResidueRepair(agent)) {
    toast("当前设备不支持安全的挖矿状态修复，请先更新 Agent 并保持在线", "error");
    return;
  }
  state.miningResidueRepair = {
    agentId: agent.id,
    agentName: agent.name,
    phase: "scanning",
    scan: null,
    error: "",
    message: "",
    explicitCandidate: agentSupportsExplicitResidueCandidate(agent),
  };
  $("#miningResidueConfirmName").value = "";
  $("#miningResidueResetSrb").checked = true;
  $("#miningResidueResetNvml").checked = true;
  $("#miningResidueRestart").checked = true;
  $("#miningResidueDialog").showModal();
  await scanMiningResidue();
}

function closeMiningResidueRepair() {
  const repair = state.miningResidueRepair;
  if (["cleaning", "verifying", "restarting"].includes(repair?.phase)) {
    toast("修复任务正在设备上执行，完成前不能关闭此窗口", "error");
    return;
  }
  $("#miningResidueDialog").close();
}

async function cleanupMiningResidue(event) {
  event.preventDefault();
  const repair = state.miningResidueRepair;
  if (!repair?.agentId || !repair?.scan) return;
  if ($("#miningResidueConfirmName").value !== repair.agentName) {
    state.miningResidueRepair.error = `请输入“${repair.agentName}”以确认。`;
    renderMiningResidueRepair();
    return;
  }
  const targets = $$("[data-mining-residue-target]:checked", $("#miningResidueFindings")).map((input) => ({
    role: input.dataset.role,
    target_fingerprint: input.dataset.targetFingerprint,
    ...(input.dataset.candidateFingerprint
      ? { candidate_fingerprint: input.dataset.candidateFingerprint }
      : {}),
  }));
  const resetSrb = $("#miningResidueResetSrb").checked;
  const resetNvml = $("#miningResidueResetNvml").checked;
  const restart = $("#miningResidueRestart").checked;
  const restartIssue = () => {
    const device = state.agents.find(row => row.id === repair.agentId);
    return device ? scriptRestartIssue(device, miningStatusForAgent(device)) : "设备状态已变化";
  };
  const blocked = restart && restartIssue();
  if (blocked) {
    state.miningResidueRepair.error = blocked + "。请取消清理后的自动重启。";
    renderMiningResidueRepair();
    return;
  }
  if (!targets.length && !resetSrb && !resetNvml) {
    state.miningResidueRepair.error = "请至少选择一个已确认运行位或明确候选进程，或选择一项 OC 硬件复位。";
    renderMiningResidueRepair();
    return;
  }
  if (restart && !targets.length) {
    state.miningResidueRepair.error = "自动重启前必须至少选择一个已确认运行位或明确候选进程；只有 OC 复位时请取消“清理后重新启动挖矿”，避免启动重复矿工。";
    renderMiningResidueRepair();
    return;
  }

  const token = ++state.miningResidueRepairToken;
  state.miningResidueRepair = { ...repair, phase: "cleaning", error: "", message: "" };
  renderMiningResidueRepair();
  let cleanupCompleted = false;
  try {
    const queued = await api(`/api/agents/${encodeURIComponent(repair.agentId)}/commands`, {
      method: "POST",
      body: {
        action: "cleanup_mining_residue.v1",
        payload: {
          scan_fingerprint: repair.scan.scan_fingerprint,
          targets,
          reset_srbminer_oc: resetSrb,
          reset_nvml_oc: resetNvml,
        },
      },
    });
    const cleanupCommand = await waitForMiningResidueCommand(queued.id, token, 300_000);
    if (cleanupCommand.status !== "succeeded") throw new Error(commandErrorMessage(cleanupCommand));
    cleanupCompleted = true;
    if (restart) {
      state.miningResidueRepair = { ...state.miningResidueRepair, phase: "verifying", error: "" };
      renderMiningResidueRepair();
      const verificationCommand = await api(`/api/agents/${encodeURIComponent(repair.agentId)}/commands`, {
        method: "POST",
        body: { action: "scan_mining_residue.v1", payload: {} },
      });
      const verified = await waitForMiningResidueCommand(verificationCommand.id, token, 120_000);
      if (verified.status !== "succeeded") throw new Error(`残留已清理，但重新扫描失败：${commandErrorMessage(verified)}`);
      const verificationScan = verified.result;
      if (!verificationScan || !/^[0-9a-f]{64}$/.test(String(verificationScan.scan_fingerprint || "")) || !Array.isArray(verificationScan.findings)) {
        throw new Error("残留已清理，但 Agent 返回的复查结果无效");
      }
      state.miningResidueRepair = { ...state.miningResidueRepair, scan: verificationScan };
      const unresolved = verificationScan.findings.some((finding) => finding?.status !== "no_record");
      if (unresolved) {
        state.miningResidueRepair = {
          ...state.miningResidueRepair,
          phase: "incomplete",
          error: "",
          message: "已完成所选清理和 OC 复位，但重新扫描仍发现矿工运行记录或候选进程；为避免重复矿工，本次未自动重启。请查看复查结果后再次处理。",
        };
      } else {
        state.miningResidueRepair = { ...state.miningResidueRepair, phase: "restarting", error: "" };
        renderMiningResidueRepair();
        const reason = restartIssue();
        if (reason) throw new Error("已完成清理，但未重启。" + reason);
        const restartCommand = await api(`/api/agents/${encodeURIComponent(repair.agentId)}/commands`, {
          method: "POST",
          body: { action: "restart_mining", payload: {} },
        });
        const restarted = await waitForMiningResidueCommand(restartCommand.id, token, 180_000);
        if (restarted.status !== "succeeded") throw new Error(`残留已清理，但重新启动挖矿失败：${commandErrorMessage(restarted)}`);
        state.miningResidueRepair = {
          ...state.miningResidueRepair,
          phase: "succeeded",
          error: "",
          message: "旧运行记录已安全处理，飞行表与控制端保存的 OC 已重新应用。",
        };
      }
    } else {
      state.miningResidueRepair = {
        ...state.miningResidueRepair,
        phase: "succeeded",
        error: "",
        message: "旧运行记录已安全处理；按你的选择，本次没有重新启动挖矿。",
      };
    }
    toast(state.miningResidueRepair.message);
    await refreshAll(true);
  } catch (error) {
    if (token !== state.miningResidueRepairToken) return;
    state.miningResidueRepair = {
      ...state.miningResidueRepair,
      phase: "error",
      error: error.message,
      message: cleanupCompleted
        ? "安全清理已经完成，但后续重新启动未完成；可以重新扫描后再试。"
        : "清理没有完成；身份不明确的进程不会被结束。",
    };
  }
  renderMiningResidueRepair();
}

function minerLogLineKind(line) {
  const text = String(line || "");
  // Ignore labels inside hostnames such as pool.example.invalid.
  if (/(?:^|[^\w.])(?:error|fatal|failed|failure|exception|panic|invalid|rejected|denied|crash(?:ed)?)\b(?!\.[\w-])|connection\s+(?:lost|closed)/i.test(text)) {
    return { name: "error", label: "ERROR" };
  }
  if (/\b(?:warn(?:ing)?|retry(?:ing)?|stale|timeout|unsupported|disabled)\b/i.test(text)) {
    return { name: "warning", label: "WARN" };
  }
  if (/\b(?:share(?:s)?|accepted)\b/i.test(text)) {
    return { name: "share", label: "SHARE" };
  }
  if (/\b(?:hash\s*rate|hashrate|speed)\b|\b\d+(?:\.\d+)?\s*[kmgtep]?h\s*\/\s*s\b/i.test(text)) {
    return { name: "hashrate", label: "RATE" };
  }
  if (/\b(?:pool|stratum|new\s+job|difficulty|diff|connected|connecting)\b/i.test(text)) {
    return { name: "pool", label: "POOL" };
  }
  if (/\b(?:success(?:ful(?:ly)?)?|ready|started|online)\b/i.test(text)) {
    return { name: "success", label: "OK" };
  }
  return { name: "info", label: "INFO" };
}

function liveMinerLogOverlap(previous, current) {
  const maximum = Math.min(previous.length, current.length);
  for (let size = maximum; size > 0; size -= 1) {
    let matches = true;
    for (let index = 0; index < size; index += 1) {
      if (previous[previous.length - size + index] !== current[index]) {
        matches = false;
        break;
      }
    }
    if (matches) return size;
  }
  return 0;
}

function appendLiveMinerLogSnapshot(session, result) {
  const document = result && typeof result === "object" ? result : {};
  const capturedAt = String(document.captured_at || new Date().toISOString());
  const logs = Array.isArray(document.logs) ? document.logs.slice(0, 8) : [];
  let appended = 0;
  logs.forEach((entry) => {
    // Dual mining reports one entry per (role, source); key the dedup state
    // by both so the primary and secondary legs never collide.
    const role = ["primary", "secondary"].includes(entry?.role) ? entry.role : "";
    const source = String(entry?.source || "miner").slice(0, 256);
    const dedupKey = `${role}:${source}`;
    const current = Array.isArray(entry?.lines)
      ? entry.lines.slice(0, 500).map((line) => String(line).slice(0, 4096))
      : [];
    const previous = session.previousBySource.get(dedupKey) || [];
    const overlap = liveMinerLogOverlap(previous, current);
    current.slice(overlap).forEach((line) => {
      const sequence = session.dropped + session.lines.length;
      session.lines.push({ role, source, line, capturedAt, sequence });
      appended += 1;
    });
    session.previousBySource.set(dedupKey, current);
  });
  const overflow = Math.max(0, session.lines.length - 2000);
  if (overflow) {
    session.lines.splice(0, overflow);
    session.dropped += overflow;
  }
  session.lastResult = document;
  session.lastReceivedAt = capturedAt;
  return appended;
}

function liveMinerLogRoleLabel(role) {
  if (role === "primary") return "主挖";
  if (role === "secondary") return "副挖";
  return "矿工";
}

// Wrap numeric tokens (hashrates, percentages, counts) so the monospace
// stream reads like highlighted source. Runs on the escaped string, split
// around HTML entities so their digits are never rewrapped.
function liveMinerLogHighlight(escapedText) {
  return escapedText
    .split(/(&#039;|&quot;|&lt;|&gt;|&amp;)/)
    .map((chunk) => /^(?:&#039;|&quot;|&lt;|&gt;|&amp;)$/.test(chunk)
      ? chunk
      : chunk.replace(
          /(\d[\d.,]*\s*[kmgtp]?h\/s|\d[\d.,]*%|\d[\d.,]*)/gi,
          '<span class="miner-live-num">$1</span>',
        ))
    .join("");
}

function liveMinerLogLineMarkup(entry, options) {
  const opts = options || {};
  const kind = minerLogLineKind(entry.line);
  const captured = new Date(entry.capturedAt);
  const time = Number.isNaN(captured.getTime())
    ? "--:--:--"
    : opts.clock ? opts.clock.format(captured) : captured.toLocaleTimeString("zh-CN", { hour12: false });
  const roleBadge = opts.showRole
    ? `<span class="miner-live-role is-${escapeHtml(entry.role || "legacy")}" title="${escapeHtml(entry.role || "miner")} · ${escapeHtml(entry.source)}">${liveMinerLogRoleLabel(entry.role)}</span>`
    : "";
  return `<div class="miner-live-line${opts.showRole ? " has-role" : ""} is-${kind.name}" data-log-sequence="${Number.isSafeInteger(entry.sequence) ? entry.sequence : ""}"><span class="miner-live-time" title="采集时间 · ${escapeHtml(entry.source)}">${time}</span><span class="miner-live-kind">${kind.label}</span>${roleBadge}<span class="miner-live-text">${liveMinerLogHighlight(escapeHtml(entry.line))}</span></div>`;
}

function updateLiveMinerLogPosition() {
  const output = $("#liveMinerLogOutput");
  const away = !state.liveMinerLog?.pausedLines && output.scrollHeight - output.scrollTop - output.clientHeight >= 32;
  output.classList.toggle("has-earlier-rows", output.scrollTop > 4);
  $("#latestLiveMinerLogsButton").hidden = !away;
  $("#liveMinerLogTime").hidden = away;
}

function renderLiveMinerLogControls(session, count, total) {
  const status = $("#liveMinerLogStatus");
  const paused = !!session.pausedLines;
  const retrying = !!session.retryError;
  const message = retrying ? escapeHtml(session.retryError) : minerLogErrorMarkup(session.lastResult);
  const label = retrying ? "重试中" : message ? "采集异常" : session.lastReceivedAt ? "接收中" : "连接中";
  if (status.textContent !== label) status.textContent = label;
  status.className = `miner-live-status${message ? " is-error" : session.lastReceivedAt ? " is-active" : ""}`;
  const detail = $("#liveMinerLogDetail");
  detail.textContent = detail.title = session.lastResult?.miner_type || "";
  const notice = $("#liveMinerLogNotice");
  if (notice.innerHTML !== message) notice.innerHTML = message;
  notice.hidden = !message;

  const pause = $("#pauseLiveMinerLogsButton");
  pause.classList.toggle("is-paused", paused);
  $("span", pause).textContent = paused ? "继续" : "暂停";
  pause.setAttribute("aria-label", paused ? "继续显示并回到最新日志" : "暂停显示，仍接收新日志");
  const summary = $("#liveMinerLogCount");
  summary.textContent = count === total ? `共 ${total} 行` : `${count} / ${total} 行`;
  summary.title = session.dropped ? `已移除最早的 ${session.dropped} 行，仅保留最近 2000 行` : "显示行数 / 窗口内的日志总行数";
  const time = $("#liveMinerLogTime");
  const last = new Date(session.lastReceivedAt);
  if (paused) {
    const pending = session.dropped + session.lines.length - session.pausedAt;
    time.textContent = pending ? `已暂停 · 新增 ${pending} 行` : "已暂停显示";
  } else {
    time.textContent = session.lastReceivedAt && Number.isFinite(last.getTime())
      ? `采集于 ${last.toLocaleTimeString("zh-CN", { hour12: false })}` : "";
  }
  time.classList.toggle("is-paused", paused);
  updateLiveMinerLogPosition();
}

function renderLiveMinerLogs() {
  const session = state.liveMinerLog;
  const output = $("#liveMinerLogOutput");
  if (!session || !output) return;
  const oldHeight = output.clientHeight;
  const nearBottom = output.scrollHeight - output.scrollTop - oldHeight < 32;
  const lines = session.pausedLines || session.lines;
  // Tabs exist only when dual mining streams more than one leg; a single
  // miner keeps the view clean without any tab bar.
  const roles = [...new Set(lines.map((entry) => entry.role || "legacy"))];
  const tabs = $("#liveMinerLogTabs");
  if (tabs) {
    if (roles.length > 1) {
      if (!roles.includes(session.activeTab)) session.activeTab = "all";
      const order = ["primary", "secondary", "legacy"];
      const sorted = roles.sort((a, b) => order.indexOf(a) - order.indexOf(b));
      const markup = [
        `<button type="button" class="miner-live-tab" data-tab="all" aria-pressed="${session.activeTab === "all"}">全部</button>`,
        ...sorted.map((role) => `<button type="button" class="miner-live-tab" data-tab="${escapeHtml(role)}" aria-pressed="${session.activeTab === role}">${liveMinerLogRoleLabel(role)}</button>`),
      ].join("");
      if (tabs.innerHTML !== markup) {
        const focused = tabs.ownerDocument?.activeElement;
        const focusedTab = focused?.dataset?.tab && tabs.contains(focused) ? focused.dataset.tab : null;
        tabs.innerHTML = markup;
        if (focusedTab) {
          const buttons = tabs.querySelectorAll("[data-tab]");
          ([...buttons].find(button => button.dataset.tab === focusedTab) || buttons[0])?.focus({preventScroll: true});
        }
      }
      tabs.hidden = false;
    } else {
      session.activeTab = "all";
      tabs.hidden = true;
      tabs.innerHTML = "";
    }
  }
  const activeTab = session.activeTab === "all" ? null : session.activeTab;
  const search = (session.search || "").trim().toLowerCase();
  const kind = session.kind || "all";
  const filtering = search || kind !== "all";
  const visible = activeTab || filtering ? lines.filter((entry) =>
    (!activeTab || (entry.role || "legacy") === activeTab)
    && (!search || entry.line.toLowerCase().includes(search))
    && (kind === "all" || minerLogLineKind(entry.line).name === kind)) : lines;
  const empty = visible.length ? "" : filtering ? "没有匹配的日志，请调整关键词或类型"
    : session.pausedLines ? "已暂停显示，点击继续查看新日志"
    : session.lastReceivedAt ? "暂无日志，等待新行…"
    : session.status === "waiting" ? "等待设备返回矿工日志…" : "正在请求矿工日志…";
  const showRole = roles.length > 1 && !activeTab;
  const view = {tab: session.activeTab, search, kind, showRole, first: visible[0], last: visible.at(-1), count: visible.length, empty};
  const previous = session.renderedView;
  const sameFilter = previous && previous.tab === view.tab && previous.search === search && previous.kind === kind;
  // The second miner can start reporting while someone is reading history.
  // Redraw the role column without treating it as a user-requested tab change.
  const sameLayout = sameFilter && previous.showRole === showRole;
  if ($("#liveMinerLogStatus")) renderLiveMinerLogControls(session, visible.length, lines.length);
  // Lines only append or expire from the front. Queue/poll status changes
  // can update the header without replacing an unchanged log or its selection.
  if (sameLayout && previous.first === view.first && previous.last === view.last && previous.empty === empty) {
    if (nearBottom && !session.pausedLines && oldHeight !== output.clientHeight) output.scrollTop = output.scrollHeight;
    return;
  }
  // Follow the stream only when the user is already at the bottom, so
  // scrolling back through history is not hijacked by new lines.
  const keepPosition = !nearBottom && sameFilter && view.first && (!sameLayout || previous.first !== view.first);
  let anchor = keepPosition ? `[data-log-sequence="${view.first.sequence}"]` : null;
  if (keepPosition && !sameLayout && output.ownerDocument) {
    const rect = output.getBoundingClientRect();
    const row = output.ownerDocument.elementFromPoint(rect.left + 8, rect.top + 2)?.closest("[data-log-sequence]");
    if (row && output.contains(row)) anchor = `[data-log-sequence="${row.dataset.logSequence}"]`;
  }
  const oldTop = anchor ? output.querySelector(anchor)?.getBoundingClientRect().top : null;
  if (visible.length) {
    const options = { showRole, clock: new Intl.DateTimeFormat("zh-CN", { timeStyle: "medium", hour12: false }) };
    if (sameLayout && previous.first === view.first && output.insertAdjacentHTML) {
      const added = visible.slice(previous.count).map(entry => liveMinerLogLineMarkup(entry, options)).join("");
      output.insertAdjacentHTML("beforeend", added);
    } else {
      output.innerHTML = visible.map(entry => liveMinerLogLineMarkup(entry, options)).join("");
    }
    if (nearBottom || !sameFilter) output.scrollTop = output.scrollHeight;
    else if (anchor) {
      const newTop = output.querySelector(anchor)?.getBoundingClientRect().top;
      output.scrollTop = Number.isFinite(oldTop) && Number.isFinite(newTop)
        ? output.scrollTop + newTop - oldTop : 0;
    }
  } else {
    output.innerHTML = `<div class="miner-live-empty">${escapeHtml(empty)}</div>`;
  }
  session.renderedView = view;
}

function logPollingDelay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      const error = new Error("log polling stopped");
      error.name = "AbortError";
      reject(error);
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    const abort = () => {
      window.clearTimeout(timer);
      const error = new Error("log polling stopped");
      error.name = "AbortError";
      reject(error);
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

function liveMinerLogSessionActive(session) {
  return state.liveMinerLog === session
    && session.active
    && session.token === state.liveMinerLogToken
    && $("#liveMinerLogDialog")?.open;
}

async function requestLiveMinerLogSnapshot(session) {
  const agent = state.agents.find((item) => item.id === session.agentId);
  const unavailable = minerLogUnavailableReason(agent);
  if (unavailable) throw new Error(unavailable);
  session.status = "queueing";
  renderLiveMinerLogs();
  const queued = await api(`/api/agents/${encodeURIComponent(session.agentId)}/commands?live=true`, {
    method: "POST",
    body: { action: "collect_miner_logs", payload: {} },
    signal: session.controller.signal,
  });
  if (!liveMinerLogSessionActive(session)) {
    await cancelMinerLogCommand(queued.id);
    return null;
  }
  session.commandId = queued.id;
  session.status = "waiting";
  renderLiveMinerLogs();
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline && liveMinerLogSessionActive(session)) {
    await logPollingDelay(1_000, session.controller.signal);
    const command = await api(`/api/commands/${encodeURIComponent(queued.id)}`, {
      signal: session.controller.signal,
    });
    if (command.status === "succeeded") {
      session.commandId = null;
      return command.result;
    }
    if (["failed", "cancelled", "expired"].includes(command.status)) {
      session.commandId = null;
      throw new Error(command.error || `日志任务状态：${commandStatus(command.status)}`);
    }
  }
  if (liveMinerLogSessionActive(session)) {
    session.commandId = null;
    await cancelMinerLogCommand(queued.id);
    throw new Error("等待 45 秒仍未收到日志，设备可能离线");
  }
  return null;
}

async function runLiveMinerLogLoop(session) {
  while (liveMinerLogSessionActive(session)) {
    try {
      const result = await requestLiveMinerLogSnapshot(session);
      if (!result || !liveMinerLogSessionActive(session)) return;
      appendLiveMinerLogSnapshot(session, result);
      session.retryError = "";
      session.status = "receiving";
      renderLiveMinerLogs();
      await logPollingDelay(750, session.controller.signal);
    } catch (error) {
      if (error?.name === "AbortError" || !liveMinerLogSessionActive(session)) return;
      session.commandId = null;
      session.status = "retrying";
      session.retryError = error.message || "未能采集日志，正在重试";
      renderLiveMinerLogs();
      try {
        await logPollingDelay(3_000, session.controller.signal);
      } catch (delayError) {
        if (delayError?.name === "AbortError") return;
        throw delayError;
      }
    }
  }
}

function stopLiveMinerLogs() {
  const session = state.liveMinerLog;
  state.liveMinerLogToken += 1;
  if (!session) return;
  session.active = false;
  state.liveMinerLog = null;
  session.controller.abort();
  const commandId = session.commandId;
  session.commandId = null;
  if (commandId && state.token) void cancelMinerLogCommand(commandId);
}

function openLiveMinerLogs() {
  const agent = state.selectedAgent;
  const unavailable = minerLogUnavailableReason(agent);
  if (unavailable) { toast(unavailable, "error"); return; }
  stopLiveMinerLogs();
  const dialog = $("#liveMinerLogDialog");
  const token = ++state.liveMinerLogToken;
  const session = {
    token,
    agentId: agent.id,
    agentName: agent.name,
    active: true,
    status: "opening",
    commandId: null,
    controller: new AbortController(),
    previousBySource: new Map(),
    lines: [],
    dropped: 0,
    lastResult: null,
    lastReceivedAt: null,
    activeTab: "all",
    search: "",
    kind: "all",
    pausedLines: null,
    pausedAt: 0,
    retryError: "",
  };
  state.liveMinerLog = session;
  $("#liveMinerLogSearch").value = "";
  $("#liveMinerLogKind").value = "all";
  $("#liveMinerLogAgentName").textContent = agent.name;
  $("#liveMinerLogAgentName").title = agent.name;
  if (!dialog.open) dialog.showModal();
  renderLiveMinerLogs();
  void runLiveMinerLogLoop(session);
}

function clearLiveMinerLogs() {
  const session = state.liveMinerLog;
  if (!session) return;
  session.lines = [];
  session.dropped = 0;
  session.pausedLines = null;
  renderLiveMinerLogs();
}

function toggleLiveMinerLogPause() {
  const session = state.liveMinerLog;
  if (!session) return;
  // Freeze just the displayed rows. The bounded receive buffer and dedup
  // cursors continue to advance even if the Agent repeats a snapshot.
  if (session.pausedLines) {
    session.pausedLines = null;
  } else {
    session.pausedLines = session.lines.slice();
    session.pausedAt = session.dropped + session.lines.length;
  }
  renderLiveMinerLogs();
  if (!session.pausedLines) {
    const output = $("#liveMinerLogOutput");
    output.scrollTop = output.scrollHeight;
  }
}

function agentCpuModel(agent) {
  const inventory = agent?.inventory && typeof agent.inventory === "object" ? agent.inventory : {};
  const metrics = agent?.metrics && typeof agent.metrics === "object" ? agent.metrics : {};
  const cpu = metrics.cpu && typeof metrics.cpu === "object" ? metrics.cpu : {};
  const model = [inventory.cpu_model, inventory.processor, cpu.model, cpu.model_name]
    .find((value) => typeof value === "string" && value.trim());
  return model ? model.trim() : "型号未上报";
}

function agentMemoryTotal(agent) {
  const metrics = agent?.metrics && typeof agent.metrics === "object" ? agent.metrics : {};
  const memory = metrics.memory && typeof metrics.memory === "object" ? metrics.memory : {};
  const inventory = agent?.inventory && typeof agent.inventory === "object" ? agent.inventory : {};
  const total = memory.total_bytes ?? metrics.memory_total_bytes ?? inventory.memory_total_bytes;
  return total == null ? "容量未上报" : formatBytes(total);
}

function agentDiskSnapshot(agent) {
  const disks = Array.isArray(agent?.metrics?.disks) ? agent.metrics.disks.filter((item) => item && typeof item === "object") : [];
  const root = disks.find((item) => item.mountpoint === "/")
    || disks.find((item) => String(item.mountpoint || "").toUpperCase() === "C:\\")
    || disks[0] || null;
  const reportedFree = root?.free_bytes;
  const freeBytes = typeof reportedFree === "number" && Number.isFinite(reportedFree) && reportedFree >= 0
    ? reportedFree : null;
  const total = root?.total_bytes;
  return {
    freeBytes,
    freePercent: freeBytes !== null && Number.isFinite(total) && total > 0 && freeBytes <= total
      ? freeBytes / total * 100 : null,
    mountpoint: String(root?.mountpoint || "").slice(0, 64),
    source: freeBytes === null ? "磁盘空间未上报" : agent?.status === "online" ? "最近心跳上报" : "离线上次上报",
  };
}

function minerCacheUnavailableReason(agent, preparationReason = "") {
  if (!agent || agent.status !== "online") return "设备离线，联机后才能扫描旧矿工";
  if (!Array.isArray(agent.capabilities) || !agent.capabilities.includes(MINER_CACHE_CLEANUP_CAPABILITY)) {
    return "此 Agent 不支持安全清理旧矿工，请先更新被控端";
  }
  return preparationReason || "";
}

function deviceDiskMarkup(agent) {
  const disk = agentDiskSnapshot(agent);
  const available = disk.freePercent === null ? disk.source : `可用 ${metric(disk.freePercent)}`;
  return `<div class="metric-box device-disk-card"><span>磁盘可用空间</span><strong>${disk.freeBytes === null ? "—" : escapeHtml(formatBytes(disk.freeBytes))}</strong><small title="${escapeHtml(disk.source)}">${escapeHtml(available)}${disk.mountpoint ? ` · ${escapeHtml(disk.mountpoint)}` : ""}</small>${resourceMeterMarkup(agent, disk.freePercent)}</div>`;
}

async function forgetMissingDeviceGpuOc(gpuUuid, button = null) {
  const agent = state.selectedAgent;
  const canOperate = state.user?.role === "operator" || state.user?.role === "admin";
  const entry = gpuMissingDesiredOcEntries(agent).find((candidate) => (
    gpuMetricUuid({ uuid: candidate?.gpu_uuid }) === gpuUuid
  ));
  const index = Number(entry?.setting?.index);
  if (!agent || !entry || !Number.isInteger(index) || index < 0 || index > 31) {
    toast("该缺席 OC 记录已变化，请刷新设备后重试", "error");
    return;
  }
  if (!canOperate || agent.status !== "online" || !agentVersionAtLeast(agent.agent_version, [0, 6, 16])) {
    toast(canOperate ? "设备必须在线且 Agent 不低于 0.6.16" : "当前账号没有删除权限", "error");
    return;
  }
  const name = String(entry.name || `GPU ${index}`);
  if (!window.confirm(`确认处理设备“${agent.name}”的已缺席 OC 记录“${name}”？\n\nGPU UUID: ${gpuUuid}\n\n该 UUID 当前未被设备上报。本操作只删除控制端保存记录，不会向任何显卡下发恢复默认命令。`)) return;
  if (!window.confirm(`再次确认永久删除 GPU UUID ${gpuUuid} 的已缺席 OC 记录？\n\n只有确认该显卡已经永久移除或更换后才能继续。`)) return;
  if (button) button.disabled = true;
  try {
    const result = await api(`/api/agents/${encodeURIComponent(agent.id)}/gpu-oc/${index}?gpu_uuid=${encodeURIComponent(gpuUuid)}&forget_stale=true`, { method: "DELETE" });
    if (result?.status !== "deleted" || result?.reset_command !== null) {
      throw new Error("控制端未确认缺席 OC 记录已在不触碰硬件的情况下删除");
    }
    toast(`已删除 ${name} 的缺席 OC 记录；未向设备下发硬件任务`);
    await refreshAll(true);
  } catch (requestError) {
    toast(requestError.message, "error");
  } finally {
    if (button?.isConnected) button.disabled = false;
  }
}

async function deleteDeviceGpuOc() {
  const target = state.deviceGpuOcTarget;
  if (target?.pending) return;
  const agent = target ? state.agents.find((item) => item.id === target.agentId) : null;
  if (deviceRuntimePreparationReason(agent)) { $("#deviceGpuOcError").textContent = deviceRuntimePreparationReason(agent); return; }
  const error = $("#deviceGpuOcError");
  error.textContent = "";
  if (!target || !agent || !target.hasSaved) {
    error.textContent = "控制端没有这张卡的已保存 OC 参数。";
    return;
  }
  const currentGpu = (Array.isArray(agent.metrics?.gpus) ? agent.metrics.gpus : [])
    .find((gpu) => gpuMetricUuid(gpu) === target.uuid);
  if (currentGpu?.driver_available === false) {
    error.textContent = "显卡驱动异常，当前不能下发 OC 恢复默认任务";
    return;
  }
  if (!window.confirm(`确认删除 ${target.name}（GPU ${target.index}）在控制端保存的 NVML OC 参数，并将该卡恢复默认值？`)) return;
  setDeviceGpuOcPending(target, true);
  try {
    const result = await api(`/api/agents/${encodeURIComponent(agent.id)}/gpu-oc/${target.index}?gpu_uuid=${encodeURIComponent(target.uuid)}`, { method: "DELETE" });
    if (state.deviceGpuOcTarget !== target) return;
    if (result?.status !== "reset_pending" || !result?.reset_command) {
      throw new Error("控制端未确认 GPU 恢复默认任务已排队");
    }
    $("#deviceGpuOcDialog").close();
    state.deviceGpuOcTarget = null;
    toast(`GPU ${target.index} 恢复默认任务已排队，成功后才删除保存记录`);
    await refreshAll(true);
  } catch (requestError) {
    if (state.deviceGpuOcTarget === target) error.textContent = requestError.message;
  } finally {
    setDeviceGpuOcPending(target, false);
  }
}

function miningAutostartMarkup(agent, canOperate) {
  const capable = agentVersionAtLeast(agent?.agent_version, [0, 5, 2]);
  const enabled = agent?.mining_autostart_enabled === true;
  const statusLabel = enabled ? "已开启" : "未开启";
  const statusClass = enabled ? "enabled" : "disabled";
  const unsupportedReason = "需要 RigPilot Agent 0.5.2 或更高版本";
  if (!canOperate) {
    return `<div class="mining-autostart-card"><span class="status-pill ${statusClass}">${statusLabel}</span><p>${capable ? "控制端检测到设备进入新的系统启动周期后，只下发一次重启挖矿。" : unsupportedReason}</p></div>`;
  }
  const targetEnabled = !enabled;
  const label = enabled ? "关闭开机自启挖矿" : "开启开机自启挖矿";
  const detail = capable
    ? (enabled ? "仅关闭下次开机自动启动；不会停止当前矿工" : "保存到控制端；设备离线也可预先设置")
    : unsupportedReason;
  return `<button class="action-button mining-autostart-action${enabled ? " is-enabled" : ""}" type="button" data-mining-autostart-enabled="${targetEnabled}"${capable ? "" : ` disabled title="${escapeHtml(unsupportedReason)}"`}><strong>${label}</strong><span><b class="status-pill ${statusClass}">${statusLabel}</b>${escapeHtml(detail)}</span></button>`;
}

async function configureMiningAutostart(event) {
  const agent = state.selectedAgent;
  const button = event.currentTarget;
  const enabled = button?.dataset.miningAutostartEnabled === "true";
  if (!agent || !agentVersionAtLeast(agent.agent_version, [0, 5, 2])) {
    toast("当前 Agent 不支持开机自启挖矿，请先更新被控端", "error");
    return;
  }
  const authEpoch = state.authEpoch;
  const stillCurrent = () => authEpoch === state.authEpoch && state.selectedAgent?.id === agent.id;
  button.disabled = true;
  try {
    const response = await api(`/api/agents/${encodeURIComponent(agent.id)}/mining-autostart`, {
      method: "PATCH",
      body: { enabled },
    });
    if (!stillCurrent()) return;
    const updated = response?.agent && typeof response.agent === "object"
      ? response.agent
      : (response?.id === agent.id ? response : null);
    if (updated) {
      state.agents = state.agents.map((item) => item.id === agent.id ? updated : item);
      state.selectedAgent = updated;
      renderDevices();
      renderDrawer(updated);
    }
    toast(enabled ? "已开启开机自启挖矿" : "已关闭开机自启挖矿");
    await refreshAll(true);
  } catch (error) {
    if (!stillCurrent()) return;
    toast(error.message, "error");
    if (button?.isConnected) button.disabled = false;
  }
}

function renderDeviceHashrateHistory() {
  const container = $("#deviceHashrateChart");
  const agent = state.selectedAgent;
  if (!container || !agent) return;
  const view = state.deviceHashrateHistory?.agentId === agent.id ? state.deviceHashrateHistory : null;
  if (!view || view.loading && !view.data) {
    container.innerHTML = '<div class="device-hashrate-empty">正在读取此设备的 24 小时历史…</div>';
    return;
  }
  if (view.error) {
    container.innerHTML = `<div class="device-hashrate-empty">${escapeHtml(view.error)}</div>`;
    return;
  }
  const data = view.data && view.data.agent_id === agent.id ? view.data : null;
  const series = (Array.isArray(data?.series) ? data.series : [])
    .map((item) => ({ item, points: hashrateHistoryPoints(item) }))
    .filter((entry) => entry.points.length);
  if (!series.length) {
    container.innerHTML = '<div class="device-hashrate-empty">此设备过去 24 小时暂无可核验算力；不会显示全场曲线。</div>';
    return;
  }
  if (data.series.some((item) => item?.agent_id && item.agent_id !== agent.id)) {
    container.innerHTML = '<div class="device-hashrate-empty">历史序列的设备身份不匹配，请刷新重试。</div>';
    return;
  }
  renderHashrateSeries(container, data);
  container.insertAdjacentHTML("afterbegin", `<div class="device-hashrate-meta"><span>仅 ${escapeHtml(agent.name)} · 按币种显示</span>${view.loading ? '<span>正在更新…</span>' : ""}</div>`);
}

async function loadDeviceHashrateHistory(agentId, keepPlot = false) {
  if (!agentId || state.selectedAgent?.id !== agentId || state.deviceDetailTab !== "gpus") return;
  const prior = state.deviceHashrateHistory?.agentId === agentId ? state.deviceHashrateHistory : null;
  if (prior && (prior.loading || Date.now() - (prior.fetchedAt || 0) < 60000)) {
    if (!keepPlot) renderDeviceHashrateHistory();
    return;
  }
  const requestId = ++state.deviceHashrateRequestId;
  const authEpoch = state.authEpoch;
  state.deviceHashrateHistory = { agentId, loading: true, data: prior?.data || null, error: "", fetchedAt: prior?.fetchedAt || 0 };
  renderDeviceHashrateHistory();
  try {
    const data = await api(`/api/hashrate-history?hours=24&bucket_minutes=5&agent_id=${encodeURIComponent(agentId)}`);
    if (requestId !== state.deviceHashrateRequestId || authEpoch !== state.authEpoch || state.selectedAgent?.id !== agentId) return;
    if (data?.agent_id !== agentId) throw new Error("历史响应未确认此设备身份，已拒绝显示全场曲线。");
    state.deviceHashrateHistory = { agentId, loading: false, data, error: "", fetchedAt: Date.now() };
  } catch (error) {
    if (requestId !== state.deviceHashrateRequestId || authEpoch !== state.authEpoch || state.selectedAgent?.id !== agentId) return;
    state.deviceHashrateHistory = { agentId, loading: false, data: null, error: error.message || "设备算力历史暂不可用", fetchedAt: Date.now() };
  }
  renderDeviceHashrateHistory();
}

function deviceGpuDriversMarkup(gpus) {
  const groups = new Map();
  gpus.forEach((gpu) => {
    const version = gpuTextValue(gpu?.driver_version, "");
    if (!version) return;
    const vendor = gpuReportedVendor(gpu);
    const vendorLabel = vendor === "nvidia" ? "NVIDIA" : vendor === "amd" ? "AMD" : "厂商未确认";
    const key = `${vendor}:${version}`;
    if (!groups.has(key)) groups.set(key, { label: `${vendorLabel} ${version}`, identities: [] });
    const index = gpuMetricIndex(gpu);
    groups.get(key).identities.push(gpuReportedVendor(gpu) === "amd" || index === null ? gpuDisplayIdentity(gpu) : `GPU ${index}`);
  });
  if (!groups.size) return '<div class="device-gpu-common-driver"><span>驱动未上报</span></div>';
  const showSources = groups.size > 1 || [...groups.values()][0].identities.length !== gpus.length;
  return `<div class="device-gpu-common-driver">${[...groups.values()].map((group) => (
    `<span>驱动 ${escapeHtml(group.label)}${showSources ? ` · ${escapeHtml(group.identities.join("、"))}` : ""}</span>`
  )).join("")}</div>`;
}

function deviceDetailGpuRow(agent, gpu, canOperate = ["admin", "operator"].includes(state.user?.role)) {
  const index = gpuMetricIndex(gpu);
  const uuid = gpuMetricUuid(gpu);
  const driverUnavailable = gpu.driver_available === false;
  const status = driverUnavailable ? "驱动异常"
    : !overviewFreshOnlineAgent(agent) ? "状态未确认" : "已上报";
  const statusClass = driverUnavailable ? "failed"
    : status === "已上报" ? "online" : "offline";
  const identity = gpuReportedVendor(gpu) === "amd" || index === null ? gpuDisplayIdentity(gpu) : `GPU ${index}`;
  const vendorLabel = gpuReportedVendor(gpu) === "amd" ? "AMD · 只读监控"
    : gpuReportedVendor(gpu) === "nvidia" ? "NVIDIA" : "厂商未确认";
  const vendorMarkup = gpuMetricIsNvidia(gpu) && !driverUnavailable && /\bnvidia\b/i.test(gpu.name || "")
    ? "" : `<small class="device-gpu-vendor">${escapeHtml(vendorLabel)}</small>`;
  const reported = (field, suffix) => metric(driverUnavailable ? null : gpu[field], suffix);
  const currentPl = driverUnavailable ? null : gpuNumberValue(gpu?.power_limit_w);
  const fact = (name, label, value, note = "") => (
    `<div class="device-gpu-hardware-fact device-gpu-${name}"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong>`
    + (note ? `<small>${escapeHtml(note)}</small>` : "") + '</div>'
  );
  const identities = [
    ...(uuid ? [`UUID ${uuid}`] : ["UUID 未上报"]),
    `PCI ${gpuTextValue(gpu?.pci_bus_id, "未上报")}`,
    ...(gpuTextValue(gpu?.driver_version, "") ? [] : ["驱动未上报"]),
  ];
  const driverError = driverUnavailable
    ? `<div class="gpu-driver-error-message">${gpuMetricIsNvidia(gpu) ? "已在 PCI 总线上检测到 NVIDIA 显卡，但 NVIDIA 驱动或 nvidia-smi 未能使用该设备。请检查 BIOS 的 Above 4G Decoding、Resizable BAR、CSM/UEFI 设置及内核日志。" : "已检测到此显卡，但设备尚未确认可用驱动；请查看环境检查和诊断结果。"}</div>` : "";
  return `<tr class="device-gpu-row${driverUnavailable ? " driver-error" : ""}">
    <td class="device-gpu-cell-model" data-label="显卡型号"><div class="device-gpu-model-heading"><strong title="${escapeHtml(gpu.name || identity)}">${escapeHtml(gpu.name || identity)}</strong><span class="device-gpu-model-identity">${escapeHtml(identity)}</span></div><small title="${escapeHtml([gpuBoardLabel(gpu), gpuMemoryIdentityParts(gpu).join(" "), gpuMemoryIdentityProvenance(gpu)].filter(Boolean).join(" · "))}">${escapeHtml([gpuBoardLabel(gpu), gpuMemoryIdentityParts(gpu).join(" ")].join(" · "))}</small>${vendorMarkup}</td>
    <td class="device-gpu-cell-hashrate" data-label="算力">${driverUnavailable ? "—" : gpuMiningHashrateMarkup(agent, gpu) || "—"}</td>
    <td class="device-gpu-cell-thermals" data-label="温度 / 风扇">${fact("temperature", "温度", reported("temperature_c", "°C"))}${fact("fan", "风扇", reported("fan_speed_percent"))}</td>
    <td class="device-gpu-cell-utilization" data-label="负载 / 显存">${fact("load", "GPU 负载", reported("utilization_percent"))}${fact("memory", "显存使用", driverUnavailable ? "—" : gpuMemoryLabel(gpu))}</td>
    <td class="device-gpu-cell-clocks" data-label="核心 / 显存频率">${fact("core-clock", "核心频率", reported("graphics_clock_mhz", " MHz"))}${fact("memory-clock", "显存频率", reported("memory_clock_mhz", " MHz"))}</td>
    <td class="device-gpu-cell-power" data-label="功耗 / PL">${fact("live-power", "功耗", reported("power_w", " W"))}${fact("limits", "PL 最小 / 默认 / 最大", gpuPowerLimitsLabel(gpu), currentPl !== null ? `当前 PL ${metric(currentPl, " W")}` : "")}</td>
    <td class="device-gpu-cell-identity" data-label="硬件身份">${fact("bios", "BIOS", gpuTextValue(gpu?.vbios_version, "未上报"))}<div class="device-gpu-identity-band">${identities.map((value) => `<span class="device-gpu-identifier" title="${escapeHtml(value)}" aria-label="${escapeHtml(value)}">${escapeHtml(value)}</span>`).join("")}</div>${driverError}</td>
    <td class="device-gpu-cell-oc" data-label="OC 记录">${gpuActiveOcMarkup(agent, gpu)}</td>
    <td class="device-gpu-cell-status" data-label="状态 / 操作"><div class="device-gpu-status-actions"><span class="status-pill ${statusClass}">${status}</span>${gpuOcButtonMarkup(agent, gpu, canOperate)}</div></td>
  </tr>`;
}

// The controller retains a runtime report only after matching the launched
// flight's immutable descriptor. Do not infer the route from the edited sheet.
function runtimeAdapterMarkup(agent, status) {
  if (!agent.capabilities?.includes("managed_mining.runtime.v1") || !miningProcessIsConfirmed(status, agent)) return "";
  const roles = status.runtime_adapters;
  const records = roles?.primary && roles.secondary ? [roles.primary,roles.secondary] : [status.runtime_adapter];
  const items = [];
  for (const record of records) {
    if (record?.version !== 1 || !record.release || !/^[a-f0-9]{64}$/.test(record.digest)) return "";
    const imported = record.source === "imported" && record.miner_type === "imported";
    const adapter = imported ? importedByProfile("imported-" + record.adapter_id) : minerAdapterDefinition(record.miner_type);
    if (!adapter || (imported ? adapter.release !== record.release
        : record.source !== "builtin" || adapter.adapter_id !== record.adapter_id)) return "";
    const name = imported ? adapter.name : adapter.display_name;
    const version = imported ? " · " + escapeHtml(scriptVersionText(record)) : "";
    items.push(`<strong>${escapeHtml(name)}</strong><small>${escapeHtml(record.release)} · ${imported ? "适配" : "内置"}${version}</small>`);
  }
  return items.join("");
}

function deviceFlightSummaryMarkup(agent, canOperate, preparationReason) {
  const status = miningStatusForAgent(agent);
  const snapshot = deviceTableMiningSnapshot(agent);
  const name = deviceFlightSheetName(status) || (status?.configured ? "当前飞行表未上报名称" : "尚未配置飞行表");
  const coins = [...new Set(snapshot.rows.map((row) => row.coin).filter((coin) => coin && coin !== "—"))];
  const miner = snapshot.rows[0]?.minerIdentity || null;
  const hiveos = miningStatusUsesHiveos(status);
  const environment = hiveos ? "HiveOS 已停止支持"
    : agent.status === "online" ? "设备在线" : "设备离线";
  const environmentReady = !hiveos && agent.status === "online";
  return `<div class="device-flight-summary"><div><span>当前飞行表</span><strong>${escapeHtml(name)}</strong></div><div><span>币种</span><strong>${escapeHtml(coins.join(" / ") || status?.coin || "—")}</strong></div><div><span>挖矿软件</span>${runtimeAdapterMarkup(agent,status) || `<strong>${escapeHtml(miner?.name || status?.miner_name || "—")}</strong><small>${escapeHtml(miner?.version || status?.miner_version || "版本未上报")}${hiveos ? ' <span class="hiveos-badge">HiveOS</span>' : ""}</small>`}</div><div class="device-flight-environment"><span>运行环境</span><strong class="${environmentReady ? "is-ready" : "is-pending"}">${escapeHtml(environment)}</strong></div>${canOperate ? `<button class="text-button" type="button" data-agent-config="flight"${preparationReason ? ` disabled title="${escapeHtml(preparationReason)}"` : ""}>${status?.configured ? "更换飞行表" : "应用飞行表"} →</button>` : ""}</div>`;
}

function switchDeviceDetailTab(tab, keepPlot = false) {
  if (!["overview", "gpus", "logs"].includes(tab)) return;
  state.deviceDetailTab = tab;
  setDrawerNetworkVisibility(tab === "overview" && state.drawerNetworkAgentId === state.selectedAgent?.id);
  $("#drawerContent").dataset.activeTab = tab;
  $$('[data-device-tab]').forEach((button) => {
    const active = button.dataset.deviceTab === tab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  $$("#drawerContent > .drawer-section").forEach((section) => {
    const target = section.classList.contains("device-detail-gpus") || section.classList.contains("device-detail-gpu-missing") ? "gpus"
      : section.classList.contains("device-detail-logs") ? "logs" : "overview";
    section.classList.toggle("hidden", target !== tab);
  });
  if (tab === "logs") loadDeviceActivity(state.selectedAgent?.id);
  if (tab === "gpus") loadDeviceHashrateHistory(state.selectedAgent?.id, keepPlot);
  if (tab === "overview") {
    const agentId = state.selectedAgent?.id;
    window.requestAnimationFrame(() => {
      if (state.selectedAgent?.id !== agentId || state.deviceDetailTab !== "overview") return;
      const points = state.selectedAgentTelemetryId === agentId ? state.selectedAgentTelemetry : [];
      if ($("#telemetryChart")?.getClientRects().length) drawTelemetry(points);
    });
  }
}

function resourceMeterMarkup(agent, value) {
  const percent = gpuNumberValue(value);
  if (agent.status !== "online" || percent === null || percent < 0 || percent > 100) return "";
  return `<i class="resource-meter" style="--usage: ${percent}%" aria-hidden="true"></i>`;
}

// Keep focus, IME composition and chart inspection on the same device. All
// permissions, controls and dynamic values still come from the new template.
function patchDrawer(content, markup, keepChart) {
  const draft = document.createElement("template");
  draft.innerHTML = markup;
  const keep = new Map();
  const retain = (selector) => {
    const old = content.querySelector(selector);
    const next = draft.content.querySelector(selector);
    if (old && next) keep.set(next, old);
  };
  retain(".device-detail-telemetry");
  retain(".device-detail-tabs");
  const name = content.querySelector("#agentDisplayName");
  if (name && (name.dataset.dirty === "true" || name === document.activeElement)) retain(".device-detail-identity");

  // The graph is the first, independent section of the GPU panel. The table
  // following it still needs to be rebuilt when live card readings change.
  const oldGrid = content.querySelector(".device-detail-gpus");
  const grid = draft.content.querySelector(".device-detail-gpus");
  const chart = oldGrid?.querySelector(".device-hashrate-panel");
  const keepPlot = Boolean(keepChart && chart && grid?.firstElementChild?.matches(".device-hashrate-panel"));
  if (keepPlot) {
    for (const child of Array.from(oldGrid.childNodes)) if (child !== chart) child.remove();
    grid.firstElementChild.remove();
    oldGrid.append(...Array.from(grid.childNodes));
    keep.set(grid, oldGrid);
  }
  // The retained sections keep their relative order. Insert only the changing
  // sections around them so a focused input is never detached from the DOM.
  const retained = new Set(keep.values());
  for (const node of Array.from(content.childNodes)) if (!retained.has(node)) node.remove();
  let anchor = content.firstChild;
  for (const node of Array.from(draft.content.children)) {
    if (keep.has(node)) anchor = keep.get(node).nextSibling;
    else content.insertBefore(node, anchor);
  }
  return keepPlot;
}

function handleDeviceTab(event) {
  switchDeviceDetailTab(event.currentTarget.dataset.deviceTab);
}

function renderDrawer(agent, preserveInputs = true) {
  const renamed = $("#drawerName").textContent !== agent.name;
  if (renamed) $("#drawerName").textContent = agent.name;
  const content = $("#drawerContent");
  const sameDevice = content.dataset.agentId === agent.id;
  if (!sameDevice) state.drawerNetworkAgentId = null;
  const snapshot = sameDevice && preserveInputs ? captureDrawerState() : null;
  const activity = snapshot ? captureDeviceActivity() : null;
  const inspected = snapshot && state.deviceDetailTab === "overview" ? $("#telemetryChart")?.dataset.inspected : null;
  rememberDisclosures(content);
  content.dataset.agentId = agent.id;
  const os = osLabel(agent);
  const metrics = agent.metrics || {};
  const gpus = Array.isArray(metrics.gpus) ? metrics.gpus.filter((gpu) => gpu && typeof gpu === "object") : [];
  const canOperate = state.user?.role === "operator" || state.user?.role === "admin";
  const isAdmin = state.user?.role === "admin";
  const alerts = agent.alerts || [];
  const preparationReason = deviceRuntimePreparationReason(agent);
  const removeFlightSupported = agent.status === "online" && !preparationReason && agentVersionAtLeast(agent.agent_version, [0, 6, 1]);
  const removeFlightReason = preparationReason || (agent.status !== "online"
    ? "设备离线时不能去除飞行表"
    : "需要 RigPilot Agent 0.6.1 或更高版本");
  const residueRepairSupported = agent.status === "online" && agentSupportsMiningResidueRepair(agent);
  const residueRepairReason = agent.status !== "online"
    ? "设备离线时不能修复挖矿状态"
    : "需要支持安全选择性残留清理的新版 Agent";
  const cacheCleanupReason = minerCacheUnavailableReason(agent, preparationReason);
  const bootstrapLabel = agentBootstrapLabel(agent);
  const gpuTelemetry = overviewGpuTelemetry(agent);
  const averageGpuTemperature = gpuTelemetry.temperatures.length
    ? `${Math.round(gpuTelemetry.temperatures.reduce((sum, value) => sum + value, 0) / gpuTelemetry.temperatures.length)}°C`
    : "—";
  if (!gpus.length && state.deviceDetailTab === "gpus") state.deviceDetailTab = "overview";
  const markup = `
    <div class="device-hero"><div class="device-hero-copy"><div class="device-hero-title"><span class="status-pill ${escapeHtml(agent.status)}">${statusLabel(agent.status)}</span>${configurationRefreshBadge(agent, true)}${agentUpdateStatusMarkup(agent)}</div><p>${escapeHtml(agent.hostname)} · ${escapeHtml(agent.platform || agent.os_family)} · Agent ${escapeHtml(agent.agent_version)}${bootstrapLabel ? ` · ${escapeHtml(bootstrapLabel)}` : ""}</p></div><div class="device-hero-shortcuts"><button class="btn btn-secondary btn-small" type="button" data-device-tab="logs">日志</button><div class="device-hero-mining-controls">${miningControlButtons(agent)}</div></div></div>
    <div class="device-kpi-strip">
      <div><span><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M2 12h5l3-9 4 18 3-9h5"/></svg>当前算力</span>${deviceMiningColumnMarkup(deviceTableMiningSnapshot(agent), "hashrate")}</div>
      <div><span><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M14 2 4 14h7l-1 8 10-12h-7Z"/></svg>已上报 GPU 功耗</span><strong>${gpuTelemetry.powerCount ? overviewFormatPower(gpuTelemetry.powerW) : "—"}</strong><small>不含 CPU / 主机${gpuTelemetry.total > gpuTelemetry.powerCount ? ` · ${gpuTelemetry.total - gpuTelemetry.powerCount} 张未报` : ""}</small></div>
      <div><span><svg aria-hidden="true" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="12" rx="2"/><circle cx="10" cy="11" r="3"/><path d="M16 9h1m-1 4h1M6 17v3m4-3v3m4-3v3"/></svg>显卡数量</span><strong>${gpus.length || "—"}</strong><small>${agent.status === "online" ? "设备当前上报" : "离线上次上报"}</small></div>
      <div><span><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M9 13V5a3 3 0 0 1 6 0v8a5 5 0 1 1-6 0ZM12 9v8"/></svg>平均 GPU 温度</span><strong>${averageGpuTemperature}</strong><small>${gpuTelemetry.temperatures.length ? `${gpuTelemetry.temperatures.length} 张在线卡已上报` : "温度未确认"}</small></div>
    </div>
    ${deviceFlightSummaryMarkup(agent, canOperate, preparationReason)}
    <div class="device-detail-tabs" role="group" aria-label="设备详情分类"><button type="button" data-device-tab="overview">概览</button><button type="button" data-device-tab="gpus">显卡</button><button type="button" data-device-tab="logs">运行日志</button></div>
    ${alerts.length ? `<div class="alert-list">${alerts.map((alert) => `<div class="alert-item">${escapeHtml(alert.message)}</div>`).join("")}</div>` : ""}
    ${gpus.length ? `<section class="drawer-section device-detail-gpus"><section class="device-hashrate-panel"><h4>24 小时设备算力</h4><div id="deviceHashrateChart" aria-live="polite"><div class="device-hashrate-empty">正在读取此设备的历史…</div></div></section><div class="drawer-section-head"><div><h4>GPU 硬件监控</h4><small>按设备上报显示；NVIDIA 可用参数支持逐卡设置，AMD 显示只读监控</small></div>${deviceGpuDriversMarkup(gpus)}
      ${canManageOc(agent) && gpus.some(gpuMetricIsNvidia) ? `<button type="button" class="btn btn-secondary btn-small" data-oc-templates aria-haspopup="dialog">OC 模板${agent.oc_manager?.enabled ? " · 已启用" : ""}</button>` : ""}
      ${canOperate ? `<button class="btn btn-secondary btn-small" type="button" data-device-gpu-oc-batch${agent.status === "online" && !preparationReason && agentVersionAtLeast(agent.agent_version, [0, 6, 16]) && batchDeviceGpuCandidates(agent).length ? "" : ` disabled title="${escapeHtml(preparationReason || (agent.status !== "online" ? "设备离线时不能下发 OC" : "需要 Agent 0.6.16+ 且至少上报一张带 UUID 的 NVIDIA GPU"))}"`}>批量 OC</button>` : ""}</div><p class="device-gpu-oc-note device-gpu-oc-common-note">保存、声明和最近成功下发记录均不等同于当前生效参数。</p><div class="table-wrap"><table class="device-table device-gpu-table"><thead><tr><th>显卡型号</th><th>算力</th><th>温度 / 风扇</th><th>负载 / 显存</th><th>频率</th><th>功耗 / PL</th><th>硬件身份</th><th>OC 记录</th><th>状态 / 操作</th></tr></thead><tbody>${gpus.map((gpu) => deviceDetailGpuRow(agent, gpu, canOperate)).join("")}</tbody></table></div></section>` : ""}
    <section class="drawer-section device-detail-mining"><div class="drawer-section-head"><div><h4>挖矿状态</h4><small>由 Agent 上报，异常时可安全扫描并修复旧进程记录</small></div>${canOperate ? `<div class="miner-log-actions"><button class="btn btn-secondary btn-small" type="button" data-agent-action="collect_diagnostics"${agent.status === "online" ? "" : ' disabled title="设备离线，无法采集诊断信息"'}>采集诊断</button><button class="btn btn-secondary btn-small" type="button" data-mining-residue-repair${residueRepairSupported ? "" : ` disabled title="${escapeHtml(residueRepairReason)}"`}>修复挖矿状态</button></div>` : ""}</div><div id="miningStatusContent">${miningStatusMarkup(agent)}</div></section>
    ${minerLogSectionMarkup(agent)}
    <section class="drawer-section device-detail-resources"><div class="drawer-section-head"><div><h4>${agent.status === "online" ? "实时资源" : "上次上报的资源"}</h4>${canOperate && cacheCleanupReason ? `<small class="miner-cache-unavailable">${escapeHtml(cacheCleanupReason)}</small>` : ""}</div>${canOperate ? `<button class="btn btn-secondary btn-small" type="button" data-miner-cache-cleanup${cacheCleanupReason ? ` disabled title="${escapeHtml(cacheCleanupReason)}"` : ""}>清理旧矿工</button>` : ""}</div><div class="metric-grid">
      <div class="metric-box resource-identity"><span>CPU</span><strong class="cpu-resource-summary">${metric(metrics.cpu_percent)}<em>· ${escapeHtml(cpuTemperatureLabel(metrics, "温度未上报"))}</em></strong><small title="${escapeHtml(agentCpuModel(agent))}">${escapeHtml(agentCpuModel(agent))}</small>${resourceMeterMarkup(agent, metrics.cpu_percent)}</div>
      <div class="metric-box resource-identity"><span>内存</span><strong>${metric(metrics.memory_percent)}</strong><small>${escapeHtml(agentMemoryTotal(agent))}</small>${resourceMeterMarkup(agent, metrics.memory_percent)}</div>
      ${deviceDiskMarkup(agent)}
      <div class="metric-box"><span>GPU 利用率</span><strong>${gpuUtilizationMetric(gpus)}</strong>${resourceMeterMarkup(agent, averageGpuUtilization(gpus))}</div>
      <div class="metric-box"><span>运行时间</span><strong>${formatUptime(metrics.uptime_seconds)}</strong></div>
      <div class="metric-box"><span>GPU 数量</span><strong>${gpus.length || "—"}</strong></div>
      <div class="metric-box"><span>最后在线</span><strong>${escapeHtml(formatTime(agent.last_seen))}</strong></div>
    </div></section>
    <section class="drawer-section device-detail-network"><h4>网络与节点</h4><div id="drawerNetwork">${deviceNetworkMarkup(agent, true)}</div></section>
    <section class="drawer-section device-detail-telemetry">
      <div class="telemetry-head">
        <div><h4><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12h5l3-9 4 18 3-9h5"/></svg>资源趋势<span class="telemetry-count"></span></h4>
          <div class="trend-caption"><div class="telemetry-range"></div></div>
        </div>
        <div class="telemetry-key"></div>
      </div>
      <div class="chart-box"><div class="trend-plot">
        <canvas id="telemetryChart" tabindex="-1" role="img" aria-label="CPU 与内存使用率，方向键查看采样值"></canvas>
        <div class="trend-marker" aria-hidden="true" hidden><i class="is-cpu"></i><i class="is-memory"></i></div>
        <div class="trend-tooltip" aria-hidden="true" hidden></div>
      </div></div>
    </section>
    ${gpuMissingDesiredOcMarkup(agent, canOperate)}
    ${canOperate ? `<section class="drawer-section device-detail-config"><h4>配置下发</h4><div class="action-grid">
      <button class="action-button accent" data-agent-config="flight"${preparationReason ? ` disabled title="${escapeHtml(preparationReason)}"` : ""}><strong>应用飞行表</strong><span>${preparationReason ? escapeHtml(preparationReason) : "钱包、矿池与本地矿工模板"}</span></button>
      <button class="action-button danger" data-agent-action="remove_flight_sheet"${removeFlightSupported ? "" : ` disabled title="${escapeHtml(removeFlightReason)}"`}><strong>去除飞行表</strong><span>${removeFlightSupported ? "停止挖矿并删除设备上的当前飞行表" : escapeHtml(removeFlightReason)}</span></button>
    </div></section>` : ""}
    <section class="drawer-section device-detail-autostart"><div class="drawer-section-head"><div><h4>开机自启挖矿</h4><small>设置会持久保存；关闭不会停止当前矿工</small></div></div>${miningAutostartMarkup(agent, canOperate)}</section>
    ${canOperate ? `<section class="drawer-section device-detail-actions"><h4>主机操作</h4><div class="action-grid">
      <button class="action-button danger" data-agent-action="reboot"${preparationReason ? ` disabled title="${escapeHtml(preparationReason)}"` : ""}><strong>重启主机</strong><span>短时任务 · 需要确认</span></button>
      <button class="action-button danger" data-agent-action="shutdown"${preparationReason ? ` disabled title="${escapeHtml(preparationReason)}"` : ""}><strong>关闭主机</strong><span>短时任务 · 需要确认</span></button>
    </div></section>` : ""}
    ${isAdmin ? `<section class="drawer-section device-detail-identity"><div class="drawer-section-head"><h4>设备名称</h4><small>管理员可修改</small></div><form id="agentDetailsForm" class="agent-details-form"><label>显示名称<input id="agentDisplayName" maxlength="80" required value="${escapeHtml(agent.name)}"></label><button id="saveAgentDetailsButton" class="btn btn-secondary btn-small" type="submit">保存名称</button></form></section>` : ""}
    <section class="drawer-section device-detail-info"><h4>设备信息</h4><div class="metric-box"><span>设备 ID</span><strong>${escapeHtml(agent.id)}</strong></div></section>`;
  // Keep the live canvas, selection, scroll position and open disclosures on an unchanged heartbeat.
  if (sameDevice && preserveInputs && state.drawerMarkup === markup) {
    const prior = state.deviceHashrateHistory;
    if (state.deviceDetailTab === "gpus" && !prior?.loading
        && (!prior || Date.now() - prior.fetchedAt >= 60000)) loadDeviceHashrateHistory(agent.id);
    if (state.deviceDetailTab === "logs") loadDeviceActivity(agent.id);
    syncDrawerOverlays();
    return;
  }
  let keepPlot = false;
  if (snapshot) keepPlot = patchDrawer(content, markup, !renamed);
  else content.innerHTML = markup;
  state.drawerMarkup = markup;
  switchDeviceDetailTab(state.deviceDetailTab, keepPlot);
  // Fold the mobile flight summary and select the board layout before restoring
  // scroll. A later observer would reflow content above the active field.
  state.enhanceDrawer?.(content);
  $$('[data-device-tab]', content).forEach(button => button.addEventListener("click", handleDeviceTab));
  $$('[data-mining-action]', $("#drawerContent")).forEach((button) => button.addEventListener("click", () => {
    controlMining(button.dataset.miningAction, button.dataset.agentId, button.dataset.agentName, button);
  }));
  $$('[data-agent-action]', $("#drawerContent")).forEach((button) => button.addEventListener("click", () => openAction(button.dataset.agentAction)));
  $$('[data-agent-config]', $("#drawerContent")).forEach((button) => button.addEventListener("click", () => openDeploy(button.dataset.agentConfig)));
  $("[data-device-gpu-oc-batch]", $("#drawerContent"))?.addEventListener("click", openDeviceGpuOcBatch);
  $$('[data-forget-missing-gpu-oc]', $("#drawerContent")).forEach((button) => button.addEventListener("click", () => forgetMissingDeviceGpuOc(button.dataset.forgetMissingGpuOc, button)));
  $("[data-mining-autostart-enabled]", $("#drawerContent"))?.addEventListener("click", configureMiningAutostart);
  $("[data-mining-residue-repair]", $("#drawerContent"))?.addEventListener("click", openMiningResidueRepair);
  $("[data-miner-cache-cleanup]", $("#drawerContent"))?.addEventListener("click", openMinerCacheCleanup);
  bindConfigurationRefreshDismiss($("#drawerContent"));
  bindAgentUpdateDismiss($("#drawerContent"));
  $$('[data-refresh-mining]', $("#drawerContent")).forEach((button) => button.addEventListener("click", refreshAgentStatus));
  $("[data-live-miner-logs]", $("#drawerContent"))?.addEventListener("click", openLiveMinerLogs);
  $("#agentDetailsForm")?.addEventListener("submit", saveAgentDetails);
  restoreDisclosures(content);
  if (inspected) $("#telemetryChart").dataset.inspected = inspected;
  restoreDrawerState(snapshot);
  restoreDeviceActivity(activity);
  syncDrawerOverlays();
}

function syncDrawerOverlays() {
  state.controllerNodeView?.sync();
  if (state.ocReport) renderOcReport();
  if (state.ocTemplates && !ocTemplateAgent(state.ocTemplates)) {
    $("#ocEditorDialog").close();
    $("#ocManagerDialog").close();
  }
}

function formatUptime(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value)) return "—";
  if (value < 3600) return `${Math.floor(value / 60)} 分钟`;
  if (value < 86400) return `${Math.floor(value / 3600)} 小时`;
  return `${Math.floor(value / 86400)} 天`;
}

function telemetryTrendModel(points) {
  const percent = value => {
    const number = gpuNumberValue(value);
    return number !== null && number >= 0 && number <= 100 ? number : null;
  };
  const rows = (Array.isArray(points) ? points : []).map(point => ({
    at: Date.parse(point?.recorded_at),
    cpu: percent(point?.metrics?.cpu_percent),
    memory: percent(point?.metrics?.memory_percent),
  }));
  const start = rows[0]?.at, end = rows.at(-1)?.at;
  const timed = end > start && rows.every((row, i) => Number.isFinite(row.at) && (!i || row.at >= rows[i - 1].at));
  rows.forEach((row, i) => {
    row.position = timed ? (row.at - start) / (end - start) : rows.length === 1 ? 0.5 : i / (rows.length - 1);
  });
  const summary = key => {
    const values = rows.map(row => row[key]).filter(value => value !== null);
    return {
      last: rows.at(-1)?.[key] ?? null,
      mean: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null,
      peak: values.length ? Math.max(...values) : null,
    };
  };
  return {rows, timed, cpu: summary("cpu"), memory: summary("memory")};
}

function drawTelemetry(points) {
  const canvas = $("#telemetryChart");
  if (!canvas) return;
  const {width, height} = canvas.getBoundingClientRect();
  if (width < 80 || height < 40) return;
  const card = canvas.closest(".device-detail-telemetry");
  const model = telemetryTrendModel(points);
  const {rows, timed} = model;
  const series = [
    {key: "cpu", label: "CPU", color: themeColor("--chart-cpu", "#f5ad28")},
    {key: "memory", label: "内存", color: themeColor("--chart-memory", "#70a9e6")},
  ];
  const clock = new Intl.DateTimeFormat("zh-CN", { timeStyle: "medium", hour12: false });
  const day = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit" });
  const start = rows[0]?.at, end = rows.at(-1)?.at;
  const stamp = at => `${day.format(at)} ${clock.format(at)}`;
  const formatted = value => value === null ? "—" : `${Number(value.toFixed(1))}%`;
  const hasData = series.some(({key}) => model[key].peak !== null);
  const period = timed ? `${stamp(start)} – ${day.format(start) === day.format(end) ? clock.format(end) : stamp(end)}`
    : Number.isFinite(end) ? `最后采样 ${stamp(end)}` : "";
  const range = $(".telemetry-range", card);
  range.textContent = hasData ? period : "暂无有效采样";
  $(".telemetry-count", card).textContent = rows.length ? `${rows.length} 次采样` : "";
  $(".telemetry-key", card).innerHTML = series.map(({key,label}) => {
    const stats = model[key];
    return `<div class="trend-stat is-${key}"><span>${label}</span><strong>${formatted(stats.last)}</strong>
      <small><span>均值 ${formatted(stats.mean)}</span><i></i><span>峰值 ${formatted(stats.peak)}</span></small></div>`;
  }).join("");
  const tooltip = $(".trend-tooltip", card);
  const marker = $(".trend-marker", card);
  // On narrow plots, inspect the sample in the header instead of covering the curves.
  const compact = width < 560;
  const host = compact ? $(".trend-caption", card) : canvas.parentElement;
  if (tooltip.parentElement !== host) host.append(tooltip);
  const readout = row => {
    for (const {key} of series) {
      $(".trend-stat.is-" + key + " strong", card).textContent = formatted(row ? row[key] : model[key].last);
    }
  };
  let frame = 0, pointerX = 0;
  const cancelInspection = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };
  const clear = () => {
    cancelInspection();
    tooltip.hidden = marker.hidden = true;
    range.hidden = false;
    if (compact) readout(null);
    delete canvas.dataset.inspected;
  };
  const inspected = canvas.dataset.inspected;
  clear();
  canvas.onpointerdown = canvas.onpointermove = canvas.onpointerleave = canvas.onpointercancel = null;
  canvas.onfocus = canvas.onblur = canvas.onkeydown = null;
  canvas.tabIndex = hasData ? 0 : -1;
  canvas.setAttribute("role", hasData ? "slider" : "img");
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext("2d");
  ctx.scale(ratio, ratio);
  const left = 42, right = width - 9, top = 12, bottom = height - 28;
  const muted = themeColor("--chart-muted", "#939da8");
  const x = pos => left + pos * (right - left);
  const y = value => bottom - (bottom - top) * value / 100;
  ctx.font = "11px system-ui, sans-serif";
  ctx.fillStyle = muted;
  ctx.textBaseline = "middle";
  if (!hasData) {
    for (const attr of ["aria-valuemin","aria-valuemax","aria-valuenow","aria-valuetext"]) canvas.removeAttribute(attr);
    ctx.textAlign = "center";
    ctx.fillText("等待设备上报 CPU 或内存数据", width / 2, height / 2);
    return;
  }
  ctx.textAlign = "right";
  ctx.strokeStyle = themeColor("--chart-grid", "#39414a");
  for (const percent of [0, 25, 50, 75, 100]) {
    const py = Math.round(y(percent)) + 0.5;
    ctx.fillText(`${percent}%`, left - 9, py);
    ctx.setLineDash(percent === 0 ? [] : [3, 5]);
    ctx.beginPath();
    ctx.moveTo(left, py);
    ctx.lineTo(right, py);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  const ticks = Math.min(rows.length, Math.max(2, Math.min(7, Math.floor((right - left) / 108) + 1)));
  for (let i = 0; i < ticks; i += 1) {
    const ratio = ticks === 1 ? 0.5 : i / (ticks - 1);
    const index = Math.round(ratio * (rows.length - 1));
    const label = timed ? clock.format(start + (end - start) * ratio)
      : rows.length === 1 && Number.isFinite(start) ? clock.format(start) : `#${index + 1}`;
    ctx.textAlign = ticks === 1 ? "center" : i === 0 ? "left" : i === ticks - 1 ? "right" : "center";
    ctx.fillText(label, x(timed ? ratio : rows[index].position), height - 9);
  }
  // Fill each uninterrupted segment separately. A missing metric is never a zero.
  for (const {key, color} of series) {
    const gradient = ctx.createLinearGradient(0, top, 0, bottom);
    const stop = 1 - (model[key].peak || 0) / 100;
    gradient.addColorStop(stop, color);
    gradient.addColorStop(1, "transparent");
    let first = null, last = null;
    const finish = () => {
      if (first === null) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      ctx.lineJoin = "round";
      ctx.stroke();
      ctx.lineTo(last, bottom);
      ctx.lineTo(first, bottom);
      ctx.closePath();
      ctx.globalAlpha = 0.17;
      ctx.fillStyle = gradient;
      ctx.fill();
      ctx.globalAlpha = 1;
      first = null;
    };
    for (const row of rows) {
      if (row[key] === null) { finish(); continue; }
      last = x(row.position);
      if (first === null) {
        first = last;
        ctx.beginPath();
        ctx.moveTo(first, y(row[key]));
        ctx.fillStyle = color;
        ctx.fillRect(first - 1.5, y(row[key]) - 1.5, 3, 3);
      } else ctx.lineTo(last, y(row[key]));
    }
    finish();
    const latest = rows.at(-1);
    if (latest[key] !== null) {
      ctx.fillStyle = color;
      for (const radius of [7, 3.5]) {
        ctx.globalAlpha = radius === 7 ? 0.20 : 1;
        ctx.beginPath();
        ctx.arc(x(latest.position), y(latest[key]), radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  // Read the closest real sample rather than interpolated values between reports.
  let index = rows.length - 1;
  const select = (next, visible = true) => {
    index = Math.max(0, Math.min(next, rows.length - 1));
    const row = rows[index];
    const time = Number.isFinite(row.at) ? stamp(row.at) : `第 ${index + 1} 次采样`;
    canvas.setAttribute("aria-valuenow", String(index + 1));
    canvas.setAttribute("aria-valuetext", `${time}，CPU ${formatted(row.cpu)}，内存 ${formatted(row.memory)}`);
    if (!visible) return;
    canvas.dataset.inspected = String(row.at);
    const px = x(row.position);
    marker.hidden = tooltip.hidden = false;
    marker.style.left = px + "px";
    for (const {key} of series) {
      const dot = $(".is-" + key, marker);
      dot.hidden = row[key] === null;
      if (!dot.hidden) dot.style.top = y(row[key]) + "px";
    }
    if (compact) {
      range.hidden = true;
      tooltip.textContent = `选中采样 · ${time}`;
      readout(row);
      return;
    }
    tooltip.innerHTML = `<strong>${time}</strong>` + series.map(({key, label}) =>
      `<span class="is-${key}">${label}<b>${formatted(row[key])}</b></span>`).join("");
    const w = tooltip.offsetWidth;
    tooltip.style.left = Math.max(0, Math.min(width - w, px + w + 12 <= width ? px + 12 : px - w - 12)) + "px";
  };
  const point = () => {
    frame = 0;
    // A newer telemetry snapshot can replace the canvas handlers between frames.
    if (!canvas.isConnected || canvas.onpointermove !== inspect || state.deviceDetailTab !== "overview") return;
    const pointer = pointerX - canvas.getBoundingClientRect().left;
    const nearest = rows.reduce((best, row, i) =>
      Math.abs(x(row.position) - pointer) <= Math.abs(x(rows[best].position) - pointer) ? i : best, 0);
    if (tooltip.hidden || nearest !== index) select(nearest);
  };
  const inspect = event => {
    pointerX = event.clientX;
    if (!frame) frame = requestAnimationFrame(point);
  };
  canvas.setAttribute("aria-valuemin", "1");
  canvas.setAttribute("aria-valuemax", String(rows.length));
  canvas.onpointermove = inspect;
  canvas.onpointerdown = event => { inspect(event); canvas.focus({preventScroll:true}); };
  canvas.onpointercancel = clear;
  canvas.onpointerleave = event => { if (event.pointerType !== "touch") clear(); };
  canvas.onfocus = () => { if (!frame) select(index); };
  canvas.onblur = clear;
  canvas.onkeydown = event => {
    if (event.key === "Escape" && (frame || !tooltip.hidden)) {
      event.stopPropagation();
      clear();
      return;
    }
    const positions = {ArrowLeft:index - 1, ArrowDown:index - 1, ArrowRight:index + 1, ArrowUp:index + 1, Home:0, End:rows.length - 1};
    if (!Object.hasOwn(positions, event.key)) return;
    event.preventDefault();
    cancelInspection();
    select(positions[event.key]);
  };
  const previous = rows.findIndex(row => row.at === Number(inspected));
  select(previous >= 0 ? previous : index, previous >= 0 || document.activeElement === canvas);
}

function closeDrawer() {
  state.deviceTelemetryRequestId += 1;
  if ($("#actionDialog")?.open) $("#actionDialog").close();
  state.selectedAction = null;
  state.deployView = null;
  state.deployAgentId = null;
  if ($("#deployDialog")?.open) $("#deployDialog").close();
  state.controllerNodeView?.dialog.close();
  if ($("#minerCacheDialog")?.open) closeMinerCacheCleanup();
  if ($("#liveMinerLogDialog")?.open) $("#liveMinerLogDialog").close();
  if ($("#deviceGpuOcDialog")?.open) $("#deviceGpuOcDialog").close();
  if ($("#deviceGpuOcBatchDialog")?.open) $("#deviceGpuOcBatchDialog").close();
  for (const id of ["#ocReportDialog", "#ocEditorDialog", "#ocManagerDialog"]) {
    if ($(id)?.open) $(id).close();
  }
  stopOcWatch(state.ocReport, "已关闭设备详情");
  state.ocReport = null;
  state.ocTemplates = null;
  state.deviceGpuOcTarget = null;
  state.deviceGpuOcBatchTarget = null;
  state.deviceLogRequestId += 1;
  state.deviceLog = null;
  state.deviceHashrateRequestId += 1;
  state.deviceHashrateHistory = null;
  state.deviceDetailTab = "gpus";
  setDrawerNetworkVisibility(false);
  state.setDrawerFocus?.(false, state.selectedAgent?.id);
  state.drawerMarkup = null;
  $("#deviceDrawer")?.classList.remove("open");
  $("#deviceDrawer")?.setAttribute("aria-hidden", "true");
  $("#backdrop")?.classList.add("hidden");
  state.selectedAgent = null;
  state.selectedAgentTelemetry = [];
  state.selectedAgentTelemetryId = null;
}

function openAction(action) {
  if (!state.selectedAgent) return;
  const unavailable = ["stop_mining", "collect_miner_logs", "collect_diagnostics"].includes(action) ? "" : "";
  if (unavailable) { toast(unavailable, "error"); return; }
  if (action === "collect_diagnostics") {
    const unavailable = deviceDiagnosticUnavailableReason(state.selectedAgent);
    if (unavailable) { toast(unavailable, "error"); return; }
  }
  resetResourceEditor($("#submitActionButton"));
  state.selectedAction = action;
  const destructive = ["reboot", "shutdown", "remove_flight_sheet"].includes(action);
  $("#actionTitle").textContent = actionNames[action] || action;
  $("#actionDescription").textContent = action === "remove_flight_sheet"
    ? `该操作将停止 ${state.selectedAgent.name} 当前受管矿工，并删除设备上已应用的飞行表；完成后不会自动重新挖矿。`
    : destructive
      ? `该操作将作用于 ${state.selectedAgent.name}，只在设备及时收到任务时执行。`
      : action === "restart_service" ? "服务器仅传递服务别名；Agent 会再次检查本地允许列表。" : "设备将返回类型化的系统诊断摘要，不会执行任意命令。";
  $("#serviceField").classList.toggle("hidden", action !== "restart_service");
  $("#confirmField").classList.toggle("hidden", !destructive);
  $("#serviceName").value = "";
  $("#confirmName").value = "";
  $("#actionError").textContent = "";
  $("#submitActionButton").className = `btn ${destructive ? "btn-danger" : "btn-primary"}`;
  $("#actionDialog").showModal();
}

async function submitAction() {
  const action = state.selectedAction;
  const agent = state.selectedAgent;
  if (!action || !agent) return;

  if (action === "collect_diagnostics") {
    const unavailable = deviceDiagnosticUnavailableReason(agent);
    if (unavailable) { $("#actionError").textContent = unavailable; return; }
  }
  const payload = {};
  if (action === "restart_service") {
    payload.service = $("#serviceName").value.trim();
    if (!payload.service) { $("#actionError").textContent = "请输入服务别名。"; return; }
  }
  if (["reboot", "shutdown", "remove_flight_sheet"].includes(action)) {
    if ($("#confirmName").value !== agent.name) { $("#actionError").textContent = `请输入“${agent.name}”以确认。`; return; }
  }
  const button = $("#submitActionButton");
  if (!$("#actionDialog").open) return;
  const current = beginResourceSave(button);
  if (!current) return;
  const epoch = state.authEpoch;
  try {
    await api(`/api/agents/${encodeURIComponent(agent.id)}/commands`, { method: "POST", body: { action, payload } });
    if (epoch !== state.authEpoch) return;
    if (current() && $("#actionDialog").open) $("#actionDialog").close();
    toast(`${actionNames[action]}已进入队列`);
    await refreshAll(true);
  } catch (error) {
    if (epoch !== state.authEpoch) return;
    if (current() && $("#actionDialog").open) $("#actionError").textContent = error.message;
    else toast(`${agent.name} · ${error.message}`, "error");
  } finally {
    if (current()) button.disabled = false;
  }
}

function openEnroll() {
  clearEnrollmentSecrets();
  $("#enrollStepForm").classList.remove("hidden");
  $("#enrollStepToken").classList.add("hidden");
  $("#enrollMode").value = "new";
  $("#replacementConfirmName").value = "";
  const replacementSelect = $("#replacementAgent");
  const offlineAgents = state.agents
    .filter((agent) => agent.status === "offline")
    .sort((left, right) => String(left.name || "").localeCompare(String(right.name || ""), "zh-CN"));
  replacementSelect.innerHTML = offlineAgents.length
    ? offlineAgents.map((agent) => `<option value="${escapeHtml(agent.id)}">${escapeHtml(agent.name)} · ${escapeHtml(agent.hostname || agent.id)}</option>`).join("")
    : '<option value="">当前没有离线设备</option>';
  updateEnrollmentMode();
  $("#enrollDialog").showModal();
}

function clearEnrollmentSecrets() {
  state.enrollmentRequestId += 1;
  $("#generateTokenButton").disabled = false;
  $("#enrollmentToken").textContent = "";
  $("#agentCommand").textContent = "";
  $("#tokenExpiry").textContent = "";
  $("#replacementConfirmName").value = "";
}

function updateEnrollmentMode() {
  const replacing = $("#enrollMode").value === "replace";
  $("#enrollNewFields").classList.toggle("hidden", replacing);
  $("#enrollReplacementFields").classList.toggle("hidden", !replacing);
  $("#enrollLabel").disabled = replacing;
  $("#enrollTtl").disabled = replacing;
  $("#replacementAgent").disabled = !replacing;
  $("#replacementConfirmName").disabled = !replacing;
  $("#replacementTtl").disabled = !replacing;
  $("#generateTokenButton").textContent = replacing ? "生成继承码" : "生成注册码";
  updateReplacementConfirmationHint();
}

function updateReplacementConfirmationHint() {
  const selected = state.agents.find((agent) => agent.id === $("#replacementAgent").value);
  $("#replacementConfirmHint").textContent = selected
    ? `请输入“${selected.name}”以确认。旧设备须保持离线。若绑定已变更或关闭自启，继承后需手动应用飞行表。`
    : "请先让旧受控端离线并刷新设备列表。";
}

async function generateEnrollmentToken() {
  const button = $("#generateTokenButton");
  if (button.disabled) return;
  button.disabled = true;
  const requestId = ++state.enrollmentRequestId;
  const authEpoch = state.authEpoch;
  const stillCurrent = () => requestId === state.enrollmentRequestId && authEpoch === state.authEpoch;
  try {
    const replacing = $("#enrollMode").value === "replace";
    let result;
    if (replacing) {
      const agentId = $("#replacementAgent").value;
      const selected = state.agents.find((agent) => agent.id === agentId);
      if (!selected) throw new Error("当前没有可继承的离线设备。");
      const confirmation = $("#replacementConfirmName").value;
      if (confirmation !== selected.name) throw new Error(`请输入“${selected.name}”以确认。`);
      result = await api(`/api/agents/${encodeURIComponent(agentId)}/replacement-token`, {
        method: "POST",
        body: { confirm_name: confirmation, ttl_minutes: Number($("#replacementTtl").value) },
      });
    } else {
      result = await api("/api/enrollment-tokens", {
        method: "POST",
        body: { label: $("#enrollLabel").value.trim() || "new-device", ttl_minutes: Number($("#enrollTtl").value) },
      });
    }
    if (!stillCurrent()) return;
    $("#enrollmentToken").textContent = result.token;
    $("#tokenExpiry").textContent = `过期时间：${formatTime(result.expires_at, false)}`;
    $("#enrollmentTokenTitle").textContent = replacing ? "设备继承码已生成" : "注册码已生成";
    $("#enrollmentTokenHelp").textContent = replacing
      ? "只显示这一次。把下面内容保存为 U 盘根目录 rigpilot-replace.json，然后启动干净镜像。"
      : "只显示这一次。把服务器地址和注册码填入 Agent 配置。";
    $("#agentCommand").textContent = replacing
      ? JSON.stringify({ schema: "rigpilot.replacement.v1", replacement_token: result.token }, null, 2)
      : [
          "1. 复制 agent/config.example.json 为 agent-config.json，并填写 server_url",
          "2. 将上方注册码设置为环境变量 RIGPILOT_ENROLLMENT_TOKEN",
          "3. python -m agent --config agent-config.json",
        ].join("\n");
    $("#enrollStepForm").classList.add("hidden");
    $("#enrollStepToken").classList.remove("hidden");
  } catch (error) {
    if (stillCurrent()) toast(error.message, "error");
  } finally {
    if (stillCurrent()) button.disabled = false;
  }
}

async function copyToken() {
  const token = $("#enrollmentToken").textContent;
  try {
    await navigator.clipboard.writeText(token);
    toast("注册码已复制");
  } catch {
    toast("无法访问剪贴板，请手动复制", "error");
  }
}

// Each opening owns its draft, even when the same record is opened again.
const resourceEditorOpenings = new WeakMap();

function resetResourceEditor(button, record = null) {
  resourceEditorOpenings.set(button, {record, revision: record?.edit_revision ?? record?.dispatch_revision});
  button.disabled = false;
}

function editorHeaders(button, id, rows) {
  if (!id) return {};
  const opening = resourceEditorOpenings.get(button);
  const original = opening?.record;
  const revision = opening?.revision;
  if (original?.id !== id || !/^[0-9a-f]{64}$/.test(revision || "")) {
    throw new Error("缺少编辑版本。请保留草稿并刷新页面后重新打开。");
  }
  const latest = rows.find(item => item.id === id);
  const current = latest?.edit_revision ?? latest?.dispatch_revision;
  if (current && current !== revision) {
    const fields = [
      ["name", "名称"], ["coin", "币种"], ["address", "收款地址"], ["note", "备注"],
      ["pool_url", "矿池地址"], ["pool_password", "矿池密码"], ["wallet_id", "钱包"],
      ["wallet_address", "收款地址"], ["miner_version", "矿工版本"], ["worker_name_template", "矿工名"],
      ["extra_config", "矿工参数"], ["secondary", "副挖配置"], ["gpu_oc", "OC 配置"],
    ].filter(([key]) => JSON.stringify(original[key]) !== JSON.stringify(latest[key]))
      .map(([, label]) => label);
    throw new Error(`${fields.join("、") || "配置"}已被修改。草稿已保留，请复制需要的内容，重新打开核对后再保存。`);
  }
  return { "X-RigPilot-Edit-Revision": revision };
}

function beginResourceSave(button) {
  if (button.disabled) return null;
  button.disabled = true;
  const opening = resourceEditorOpenings.get(button);
  const epoch = state.authEpoch;
  return () => state.authEpoch === epoch && resourceEditorOpenings.get(button) === opening;
}

function openWalletDialog(wallet = null) {
  resetResourceEditor($("#createWalletButton"), wallet);
  $("#walletForm").reset();
  $("#walletError").textContent = "";
  state.editingWalletId = wallet?.id || null;
  $("#walletDialogTitle").textContent = wallet ? "编辑钱包" : "添加钱包";
  $("#createWalletButton").textContent = wallet ? "保存修改" : "保存钱包";
  const coinInput = $("#walletCoin");
  const coinHint = $("#walletCoinHint");
  const isReferenced = Boolean(wallet && state.flightSheets.some((sheet) => sheet.wallet_id === wallet.id || sheet.secondary?.wallet_id === wallet.id));
  coinInput.readOnly = isReferenced;
  coinHint.classList.toggle("hidden", !isReferenced);
  coinHint.textContent = isReferenced ? "该钱包已被飞行表引用，币种不可修改；名称、地址和备注仍可编辑。" : "";
  if (wallet) {
    $("#walletName").value = wallet.name || "";
    coinInput.value = wallet.coin || "";
    $("#walletAddress").value = wallet.address || "";
    $("#walletNote").value = wallet.note || "";
  }
  $("#walletDialog").showModal();
}

function configurationSaveMessage(label, reapply) {
  if (!reapply?.triggered) return `${label}已更新`;
  const queued = Number(reapply.queued) || 0;
  const marked = Number(reapply.marked) || 0;
  const pendingValue = Number(reapply.pending);
  const pending = Number.isFinite(pendingValue)
    ? Math.max(0, pendingValue)
    : Math.max(0, marked - queued);
  const skipped = Number(reapply.skipped) || 0;
  const failed = Number(reapply.failed) || 0;
  if (queued > 0 || pending > 0) {
    const parts = [];
    if (queued > 0) parts.push(`已下发 ${queued} 台`);
    if (pending > 0) parts.push(`${pending} 台待设备上线并开始挖矿后下发`);
    if (skipped + failed > 0) parts.push(`${skipped + failed} 台因冲突或校验失败未下发`);
    return `${label}已更新；${parts.join("，")}`;
  }
  if (skipped + failed > 0) {
    return `${label}已更新；${skipped + failed} 台设备因冲突或校验失败未下发`;
  }
  if (marked > 0) {
    return `${label}已更新；${marked} 台相关设备已标记配置更新`;
  }
  return `${label}已更新；当前没有正在使用相关配置的矿工`;
}

async function saveWallet() {
  const button = $("#createWalletButton");
  const address = $("#walletAddress").value.trim();
  $("#walletError").textContent = "";
  if (/\s/.test(address)) {
    $("#walletError").textContent = "公开地址不能包含空格；请勿填写助记词。";
    return;
  }
  const current = beginResourceSave(button);
  if (!current) return;
  try {
    const editingId = state.editingWalletId;
    const result = await api(editingId ? `/api/wallets/${encodeURIComponent(editingId)}` : "/api/wallets", {
      method: editingId ? "PUT" : "POST",
      headers: editorHeaders(button, editingId, state.wallets),
      body: {
        name: $("#walletName").value.trim(),
        coin: $("#walletCoin").value.trim(),
        address,
        note: $("#walletNote").value.trim(),
      },
    });
    if (!current()) return;
    $("#walletDialog").close();
    state.editingWalletId = null;
    toast(editingId ? configurationSaveMessage("钱包", result.reapply) : "公开钱包地址已保存");
    await refreshAll(true);
  } catch (error) {
    if (current()) $("#walletError").textContent = error.message;
  } finally {
    if (current()) button.disabled = false;
  }
}

// Imported versions are separate from the built-in catalogue. A flight references
// only the immutable version ID. Never send a package path, spec or command text.
// A script may serve several releases and algorithms. Its immutable profile is
// the saved choice, while one platform is selected later on each device.
// Public catalog rows contain identity, compatible platforms and option metadata.
// They are never executable specifications. Download and verification stay server-side.
function scriptCatalogRows(script, grouped) {
  if (!/^[a-f0-9]{64}$/.test(script.script_sha256) || !script.key || !script.name) return;
  const slots = new Map();
  for (const version of script.versions) {
    if (!version?.release || !["github","local"].includes(version.origin) || !Array.isArray(version.algorithms)) continue;
    const github = version.origin === "github";
    if (github && !["xmrig","srbminer","pearlminer"].includes(script.handler)) continue;
    for (const row of version.algorithms) {
      const algo = script.algorithms.find(a => a.name === row?.name);
      if (!algo || !/^[a-f0-9]{32}$/.test(row.id) || row.miner_profile !== "imported-" + row.id
          || row.resource !== algo.resource || !Array.isArray(row.coins) || !row.coins.length
          || !row.coins.every(c=>algo.coins.includes(c)) || !Array.isArray(row.platforms) || !row.platforms.length
          || typeof row.requires_v2 !== "boolean" || !row.launch?.flags) continue;
      if (!row.platforms.every(os => ["windows","linux"].includes(os) && script.platforms.includes(os)
          && row.programs?.[os] && row.programs[os]===script.entrypoints?.[os])) continue;
      if (script.handler==="generic" ? !["argv","json"].includes(row.launch.format)
          : row.launch.format!=="preset" || row.launch.preset!==script.handler) continue;
      const key = version.origin + ":" + version.release + ":" + row.name;
      if (slots.has(key)) {
        grouped.set(slots.get(key),null);
        grouped.set(row.id,null);
        continue;
      }
      slots.set(key,row.id);
      if (!github) {
        const existing=grouped.get(row.id);
        if (!existing || existing.script_key!==script.key || existing.release!==version.release
            || existing.algorithm!==row.name || !!existing.launch.flags.password!==!!row.launch.flags.password) continue;
        for (const os of Object.keys(existing.platforms)) {
          if (!row.platforms.includes(os)) {
            delete existing.platforms[os];
            delete existing.programs[os];
            delete existing.presetPlatforms[os];
          }
        }
        if (!Object.keys(existing.platforms).length) grouped.set(row.id,null);
        else Object.assign(existing,{origin:"local",label:"测试",requires_v2:row.requires_v2,coins:row.coins,catalogued:true});
        continue;
      }
      if (grouped.has(row.id)) {
        grouped.set(row.id,null);
        continue;
      }
      const platforms=Object.fromEntries(row.platforms.map(os=>[os,true]));
      const cached=script.bindings.filter(b=>b.origin==="github" && b.release===version.release && platforms[b.platform]);
      grouped.set(row.id,{
        id:row.id,miner_profile:row.miner_profile,script_key:script.key,script_sha256:script.script_sha256,
        name:script.name,release:version.release,origin:"github",script_version:script.script_version,
        algorithm:row.name,resource:row.resource,coins:row.coins,order:script.algorithms.indexOf(algo),
        platforms,presetPlatforms:{...platforms},programs:row.programs,launch:row.launch,requires_v2:true,
        label:version.label==="官方" && version.prerelease===false ? "官方" : "测试",
        cached:row.platforms.every(os=>cached.some(b=>b.platform===os)),catalogued:true,
      });
    }
  }
}

function versionChoice(adapter) {
  return adapter.origin==="github" ? "github:"+adapter.release : adapter.release;
}

function scriptReleaseOptions(choices) {
  const versions = new Map();
  for (const item of choices) {
    const value=versionChoice(item);
    if (!versions.has(value)) versions.set(value,{item,platforms:{}});
    Object.assign(versions.get(value).platforms,item.platforms);
  }
  const sources=[["github","GitHub"],["local","已上传的原包"]];
  return sources.map(([key,label])=>{
    const options=[...versions.entries()].filter(([,v])=>(v.item.origin || "local")===key)
      .map(([value,{item,platforms}])=>`<option value="${escapeHtml(value)}">${escapeHtml(item.release)} · ${item.label==="官方" ? "官方" : "测试"} · ${escapeHtml(importedPlatforms({platforms}))}</option>`);
    return options.length ? `<optgroup label="${label}">${options.join("")}</optgroup>` : "";
  }).join("");
}

function catalogStatus(script) {
  if (script?.refresh_error) return "GitHub 暂未同步，显示已有目录。";
  if (script?.refreshing) return "正在同步 GitHub 版本。";
  if (script?.catalog_source==="fallback") return "显示可用缓存，GitHub 同步后更新。";
  return "";
}

function importedMinerVersions() {
  if (state.minerPackageCatalogStale || state.minerScriptsStale) { state.scriptIndex=null; return []; }
  const cached=state.scriptIndex;
  if (cached && cached.packages===state.minerPackages && cached.scripts===state.minerScripts
      && cached.epoch===state.authEpoch) return cached.rows;
  const scripts = new Map((state.minerScripts || []).map(s=>[s.key,s]));
  const grouped = new Map();
  for (const pkg of state.minerPackages || []) {
    if (pkg.retired || pkg.storage_missing || pkg.available === false || pkg.source_type !== "uploaded") continue;
    for (const spec of pkg.script_bindings || []) {
      const script = scripts.get(spec?.script_key);
      if (!script || spec.origin==="github" || spec.version !== 2 || spec.name !== script.name || !spec.launch?.flags
          || spec.release!==pkg.version || !scriptCandidatePlatforms({...pkg,origin:"local",script_bindings:[]},script).includes(spec.platform)
          || spec.script_version !== script.script_version || spec.script_sha256 !== script.script_sha256
          || !/^[a-f0-9]{64}$/.test(spec.script_sha256) || !/^[a-f0-9]{64}$/.test(spec.program_sha256)
          || !["windows","linux"].includes(spec.platform) || !script.platforms.includes(spec.platform)
          || script.entrypoints?.[spec.platform] !== spec.executable
          || !/^[a-f0-9]{32}$/.test(spec.id) || spec.miner_profile !== "imported-"+spec.id
          || !/^[0-9a-f]{64}$/.test(spec.archive_sha256) || spec.archive_sha256 !== pkg.sha256
          || !script.bindings.some(b=>b.origin!=="github" && b.package_id===pkg.id && b.sha256===pkg.sha256
              && b.release===spec.release && b.platform===spec.platform)) continue;
      if (spec.launch.format==="preset") {
        const flags = spec.launch.flags;
        if (Object.keys(spec.launch).some(k=>!["format","preset","flags"].includes(k))
            || (script.handler==="pearlminer" ? Object.keys(flags).length!==0
              : Object.keys(flags).length!==1 || flags.password!=="--password")) continue;
      }
      const algorithm = script.algorithms.find(a=>a.name===spec.algorithm);
      if (!algorithm || algorithm.resource!==spec.resource || !["gpu","cpu"].includes(spec.resource)
          || !Array.isArray(spec.coins) || !spec.coins.length || JSON.stringify(algorithm.coins)!==JSON.stringify(spec.coins)
          || (script.handler==="generic" ? !["argv","json"].includes(spec.launch.format)
            : spec.launch.format!=="preset" || spec.launch.preset!==script.handler)) continue;
      const {id,platform} = spec;
      const group = grouped.get(id);
      if (!grouped.has(id)) {
        grouped.set(id,{...spec,origin:"local",label:"测试",platforms:{[platform]:true},programs:{[platform]:spec.executable},
          presetPlatforms:{[platform]:spec.launch.format==="preset"},order:script.algorithms.indexOf(algorithm)});
      } else if (group && group.script_key===script.key && group.release===spec.release && group.algorithm===spec.algorithm
                 && !!group.launch.flags.password===!!spec.launch.flags.password && !group.platforms[platform]) {
        group.platforms[platform]=true;
        group.programs[platform]=spec.executable;
        group.presetPlatforms[platform]=spec.launch.format==="preset";
      } else grouped.set(id,null);
    }
  }
  const hasCatalog=[...scripts.values()].some(s=>Array.isArray(s.versions));
  if (hasCatalog) {
    for (const script of scripts.values()) {
      if (Array.isArray(script.versions)) scriptCatalogRows(script,grouped);
    }
  }
  const rows=[...grouped.values()].filter(v=>v && (v.catalogued || !Array.isArray(scripts.get(v.script_key)?.versions)))
    .sort((a,b)=>a.name.localeCompare(b.name,"zh-CN")
      || Number(b.label==="官方")-Number(a.label==="官方")
      || Number(b.origin==="github")-Number(a.origin==="github")
      || b.release.localeCompare(a.release,"en",{numeric:true}) || a.order-b.order);
  if (hasCatalog) state.scriptIndex={packages:state.minerPackages,scripts:state.minerScripts,epoch:state.authEpoch,
    rows,byProfile:new Map(rows.map(row=>[row.miner_profile,row]))};
  else state.scriptIndex=null;
  return rows;
}

function importedByProfile(profile) {
  if (state.minerPackageCatalogStale || state.minerScriptsStale) return null;
  const rows=importedMinerVersions();
  return state.scriptIndex?.byProfile.get(profile) || (!state.scriptIndex && rows.find(item=>item.miner_profile===profile)) || null;
}

function importedPlatforms(adapter) {
  return [adapter?.platforms?.windows && "Windows", adapter?.platforms?.linux && "Linux"].filter(Boolean).join(" / ") || "平台包缺失";
}

function presetMatchesPlatform(adapter, platform, options) {
  if (adapter?.script_key === "onezerominer") return !!adapter.platforms?.[platform];
  if (!adapter?.presetPlatforms?.[platform]) return false;
  if (adapter.launch.preset !== "pearlminer") return true;
  const entry = adapter.programs?.[platform];
  const backend = options.gpu_backend || "auto";
  const cuda = options.cuda_variant || "auto";
  const required = entry === "miner" ? "amd" : "nvidia";
  return (backend === "auto" || backend === required)
    && (cuda === "auto" || entry === "miner-" + cuda);
}

function importedDeviceIssue(agent, adapter, options, secondary = null) {
  if (!adapter) return "适配版本或对应平台包不可用";
  const caps = Array.isArray(agent?.capabilities) ? agent.capabilities : [];
  if (adapter.script_key === "onezerominer" && !caps.includes("managed_mining.flight_scripts.onezerominer.v1")) {
    return "当前 Agent 不支持 OneZeroMiner 脚本，请先更新 Agent";
  }
  if (adapter.script_key === "onezerominer" && Object.keys(options || {}).length
      && !caps.includes("managed_mining.flight_scripts.onezerominer.options.v1")) {
    return "当前 Agent 不支持 OneZeroMiner 自定义参数，请升级或清空参数";
  }
  if (secondary && (!agentVersionAtLeast(agent.agent_version, [0,9,8])
      || !caps.includes("managed_mining.flight_scripts.srb_dual.v1")
      || !caps.includes("managed_mining.flight_scripts.v2"))) return "脚本双挖需要 Agent 0.9.8+ 及双挖能力";
  if (adapter.requires_v2 && (!agentVersionAtLeast(agent?.agent_version, [0,9,7])
      || !caps.includes("managed_mining.flight_scripts.v2"))) return "此版本和算法需 Agent 0.9.7+ 并上报新版适配脚本能力";
  if (!agentVersionAtLeast(agent?.agent_version, [0,9,6]) || !caps.includes("managed_mining.flight_scripts.v1")
      || !caps.includes("managed_mining.dual_process.v1")) return "需 Agent 0.9.6+ 并支持适配脚本与托管进程";
  if (!["linux","windows"].includes(agent.os_family) || !adapter.platforms?.[agent.os_family]) {
    return "没有对应系统的原生包，仅提供 " + importedPlatforms(adapter);
  }
  if (options && Object.keys(options).length && !presetMatchesPlatform(adapter, agent.os_family, options)) {
    return "此平台绑定的程序与所选参数不匹配";
  }
  if (secondary?.miner_type === "imported") {
    const error = importedDeviceIssue(agent, importedByProfile(secondary.miner_profile), secondary.extra_config);
    if (error) return "第二矿工 · " + error;
  } else if (secondary && !scriptSecondaryPlatforms(secondary).includes(agent.os_family)) {
    return "第二矿工没有匹配的平台包";
  }
  return "";
}

function importedAvailability(adapter, options, secondary = null) {
  const agents = state.agents || [];
  const count = agents.filter((agent) => !importedDeviceIssue(agent, adapter, options, secondary)).length;
  return agents.length ? `平台及能力匹配 ${count} / ${agents.length} 台` : "暂无设备可核对";
}

function importedFlightIssue(sheet) {
  if (sheet.script_retired) return "旧适配已停用";
  if (state.minerPackageCatalogStale || state.minerScriptsStale) return "软件库读取失败，请刷新重试";
  const adapter = importedByProfile(sheet.miner_profile);
  if (!adapter || adapter.release !== sheet.miner_version || adapter.algorithm.toLowerCase() !== String(sheet.algorithm).toLowerCase()
      || (sheet.script_origin && adapter.origin!==sheet.script_origin)
      || (sheet.script_key && adapter.script_key!==sheet.script_key)
      || (sheet.script_sha256 && adapter.script_sha256!==sheet.script_sha256)
      || !adapter.coins.includes(String(sheet.coin || "").toUpperCase())) {
    return "原脚本、算法、币种或软件包不可用，请核对软件库";
  }
  if (sheet.gpu_oc || sheet.execution_mode === "wsl") return "适配脚本仅支持原生运行，不接管矿工 OC";
  if (!sheet.secondary) return sheet.device_indices?.length || sheet.secondary_mode === "independent" ? "脚本单挖配置无效" : "";
  if (adapter.launch.preset !== "srbminer") return "仅 SRBMiner 脚本支持双挖";
  return scriptDualIssue(sheet, sheet.secondary, sheet.secondary_mode || "integrated");
}

// Both script legs must resolve to the same target OS. An integrated pair
// shares an executable, but its two algorithm profiles have different IDs.
function scriptSecondaryPlatforms(leg) {
  if (leg.miner_type === "imported") {
    const adapter = importedByProfile(leg.miner_profile);
    return Object.keys(adapter?.platforms || {}).filter(os => presetMatchesPlatform(adapter, os, leg.extra_config || {}));
  }
  const entry = managedVersionEntry(leg.miner_type, leg.miner_version);
  const available = platform => {
    const asset = managedVersionAsset(entry, platform);
    return asset && asset.available !== false;
  };
  return ["windows", "linux"].filter(os => {
    if (leg.miner_type !== "pearlminer") return available(os);
    const backend = leg.extra_config?.gpu_backend || "auto";
    if (os === "windows") return backend !== "amd" && available(os);
    return (backend !== "amd" && (available("linux-nvidia") || available("linux")))
      || (backend !== "nvidia" && available("linux-amd"));
  });
}

function integratedScriptChoices(primary) {
  if (primary?.launch.preset !== "srbminer") return [];
  return importedMinerVersions().filter(row => row.launch.preset === "srbminer"
    && row.script_key === primary.script_key && row.script_sha256 === primary.script_sha256
    && row.algorithm !== primary.algorithm && versionChoice(row) === versionChoice(primary)
    && Object.keys(primary.platforms).some(os => row.platforms[os] && row.programs[os] === primary.programs[os])
    && srbDualPairSupported(primary.algorithm, row.algorithm, primary.resource, row.resource));
}

function scriptDualIssue(primary, secondary, mode) {
  const first = importedByProfile(primary.miner_profile);
  const second = secondary.miner_type === "imported" ? importedByProfile(secondary.miner_profile) : null;
  if (first?.launch.preset !== "srbminer" || !["integrated","independent"].includes(mode)
      || secondary.execution_mode === "wsl" || secondary.secondary || secondary.gpu_oc) {
    return "脚本双挖仅支持以 SRBMiner 脚本为主的原生任务";
  }
  if (secondary.miner_type === "imported") {
    const issue = importedFlightIssue({...secondary, device_indices:[]});
    if (issue || second?.launch.format !== "preset") return "第二矿工 · " + (issue || "请选择原生脚本");
  } else if (!minerAdapterDefinition(secondary.miner_type) || !secondary.miner_version
      || !managedVersionIsAvailable(secondary.miner_type, secondary.miner_version)) {
    return "第二矿工或版本不可用，请重新选择";
  }
  const indices = primary.device_indices || [], peers = secondary.device_indices || [];
  const valid = list => Array.isArray(list) && list.every(i => Number.isInteger(i) && i >= 0 && i < 32)
    && new Set(list).size === list.length;
  if (!valid(indices) || !valid(peers)) return "独立双挖需要有效且唯一的 GPU 索引";
  if (mode === "integrated") {
    if (indices.length || peers.length || !integratedScriptChoices(first).some(row => row.miner_profile === second?.miner_profile)) {
      return "同进程双挖需要相同脚本、来源、版本与平台，请核对算法组合";
    }
    return "";
  }
  if (!scriptSecondaryPlatforms(secondary).some(os => first.platforms[os])) return "主挖与第二矿工没有共同支持的系统";
  const resource = second?.resource || (secondary.miner_type === "xmrig" ? "cpu" :
    minerAdapterAlgorithmResource(secondary.miner_type, secondary.algorithm, secondary.extra_config?.resource_kind));
  if (!["cpu", "gpu"].includes(resource)) return "请确认第二矿工的算法和资源";
  if (first.resource !== "gpu" || resource !== "gpu") {
    return indices.length || peers.length ? "仅两个独立的 GPU 矿工可在脚本双挖中指定显卡" : "";
  }
  if ((second?.launch.preset || secondary.miner_type) !== "srbminer") return "两路独立 GPU 挖矿需要使用支持指定显卡的 SRBMiner";
  if (!indices.length || !peers.length || indices.some(index => peers.includes(index))) return "请为两路 GPU 分别填写互不重叠的显卡索引";
  return "";
}

function importedFlightLabel(sheet) {
  const adapter = importedByProfile(sheet.miner_profile);
  const channel=sheet.script_retired ? "" : (sheet.prerelease || sheet.script_origin==="local" ? "测试" : adapter?.label || sheet.version_label || "");
  return [adapter?.name || sheet.script_key, sheet.miner_version, channel, sheet.algorithm, sheet.script_retired ? "旧适配已停用" : "适配脚本"].filter(Boolean).join(" · ");
}

// Local flight controls for the verified OneZeroMiner argv script. The
// descriptor and the four files in the registration ZIP remain unchanged.
function oneZeroFields(algorithm) {
  const fields = [];
  if (["pearlhash", "qhash"].includes(algorithm)) {
    fields.push({key:"kernel", title:"计算内核", vector:true, max:algorithm === "qhash" ? 2 : 3});
  }
  fields.push({key:"power_save", title:"节能档位", vector:true, max:3});
  if (["quantus", "poseidon2b"].includes(algorithm)) {
    fields.push({key:"intensity", title:"计算强度", vector:true, max:12});
  }
  fields.push(
    {key:"max_memory", title:"显存分配上限", unit:"%", min:1, max:100},
    {key:"stats_interval", title:"日志间隔", unit:"秒", min:5, max:86400, hint:"默认 30"},
    {key:"hashrate_avg", title:"算力平均窗口", unit:"秒", min:1, max:86400, hint:"默认 10"},
    {key:"max_no_acc", title:"无有效份额超时", unit:"分钟", min:1, max:1440, hint:"默认 15"},
    {key:"cpu_check", title:"提交前用 CPU 校验份额", toggle:true},
  );
  if (algorithm === "pearlhash") fields.push({key:"disable_pearlhash_telemetry", title:"不向矿池发送显卡型号", toggle:true});
  if (algorithm === "xelishashv3") fields.push({key:"xelis_solo", title:"Xelis 单独挖矿（Solo）", toggle:true});
  return fields;
}

function oneZeroFlag(key) {
  return "--" + key.replaceAll("_", "-");
}

function checkOneZeroOptions(algorithm, options, parsed = {}) {
  const fields = oneZeroFields(algorithm);
  const seen = new Set();
  const fail = message => { throw new Error(message); };
  function check(field, value) {
    const key = field.key;
    const flag = oneZeroFlag(key);
    if (seen.has(key)) fail(`${flag} 重复了。请只填写一次。`);
    seen.add(key);
    if (field.toggle) {
      if (value !== true) fail(`${flag} 是开关，不需要填写值。`);
    } else if (field.vector) {
      const parts = String(value).split(",");
      if (String(value).length > 256 || parts.length > 64 ||
          parts.some(v => v !== "*" && (!/^[1-9][0-9]?$/.test(v) || Number(v) > field.max))) {
        fail(`${field.title}（${flag}）只接受 1–${field.max} 或 *，多卡用英文逗号分隔。`);
      }
    } else if (!/^[0-9]{1,5}$/.test(String(value)) || Number(value) < field.min || Number(value) > field.max) {
      fail(`${field.title}（${flag}）请输入 ${field.min}–${field.max} 的整数。`);
    }
  }
  for (const field of fields) {
    if (Object.hasOwn(options,field.key)) check(field,options[field.key]);
  }
  const raw = options.extra_args || "";
  if (!raw) return;
  if (raw.length > 4096 || /[^a-zA-Z0-9=,* \t\r\n-]/.test(raw)) fail("仅支持当前算法列出的选项和数值。");
  const tokens = raw.trim().split(/\s+/);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], pos = token.indexOf("=");
    let flag = pos < 0 ? token : token.slice(0, pos);
    if (flag === "-i") flag = "--intensity";
    const field = fields.find(f => oneZeroFlag(f.key) === flag);
    if (!field) fail("当前算法不支持此参数。请核对下方允许列表，勿覆盖连接、API 或 OC。");
    const value = pos >= 0 ? token.slice(pos+1) : field.toggle ? true : tokens[++i];
    if (!field.toggle && (!value || value.startsWith("-"))) fail(`${flag} 缺少参数值。`);
    check(field, value);
    parsed[field.key] = field.vector || field.toggle ? value : Number(value);
  }
}

// Each textarea owns its own draft. Structured options go back through the
// existing typed validators. Only literal, unconsumed arguments go to extra_args.
const flightCliDrafts = new WeakMap();

function flightCliSchema(kind, algorithm, cpu, script) {
  if (kind === "onezerominer") {
    const fields = oneZeroFields(algorithm).map(f => ({
      name:f.key, flag:oneZeroFlag(f.key), title:f.title,
      type:f.toggle ? "boolean" : f.vector ? "vector" : "integer",
      minimum:f.min, maximum:f.max, unit:f.unit, hint:f.hint,
    }));
    return {kind, algorithm, script, fields};
  }
  const excluded = new Set(["tls","extra_args","gpu_backend","cuda_variant","resource_kind","quic_wallet_mode","tls_cert_sha256"]);
  const cpuOnly = new Set(["cpu_threads","cpu_threads_reduce","cpu_threads_intensity","cpu_max_threads_hint",
    "huge_pages","randomx_1gb_pages","pause_on_battery"]);
  const flags = {
    cpu_threads: kind === "xmrig" ? "--threads" : "--cpu-threads",
    huge_pages: kind === "xmrig" ? "--no-huge-pages" : "--disable-huge-pages",
    randomx_1gb_pages: kind === "xmrig" ? "--randomx-1gb-pages" : "--randomx-use-1gb-pages",
  };
  const labels = {
    keepalive:"矿池保活", extended_log:"扩展日志", cpu_threads:"CPU 线程数", cpu_threads_reduce:"减少线程数",
    cpu_threads_intensity:"CPU 线程强度", cpu_max_threads_hint:"自动线程占比", huge_pages:"禁用大页",
    randomx_1gb_pages:"启用 1 GB 大页", pause_on_battery:"电池供电时暂停",
  };
  const fields = [];
  for (const spec of minerAdapterDefinition(kind)?.options || []) {
    const name = spec.name;
    if ((spec.scope || "job") !== "job" || excluded.has(name) || (!cpu && cpuOnly.has(name))) continue;
    if (script && kind === "srbminer" && name === "randomx_1gb_pages" && !["randomx","randomarq"].includes(algorithm)) continue;
    const field = {...spec,flag:flags[name] || "--"+name.replaceAll("_","-"),title:labels[name] || spec.label || spec.description || name};
    if (name === "cpu_threads" && !["xmrig","srbminer"].includes(kind) && spec.description) field.title += " · "+spec.description;
    if (name === "cpu_threads" && kind === "xmrig" && !script) field.maximum = Math.min(256, spec.maximum ?? 256);
    fields.push(field);
  }
  return {kind, algorithm, script, fields};
}

// Keep the original token slices. Quotes and backslashes follow the controller's
// _split_extra_args rules, with no interpolation or shell evaluation.
function flightCliTokens(text) {
  const tokens = [];
  let quote = "", value = "", start = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!quote && /\s/.test(c)) {
      if (start >= 0) tokens.push({value, start, end:i});
      start = -1;
      value = "";
      continue;
    }
    if (start < 0) start = i;
    if (c === "\\" && quote !== "'") {
      let end = i + 1;
      while (text[end] === "\\") end++;
      const count = end - i;
      if (text[end] === '"') {
        value += "\\".repeat(Math.floor(count/2));
        if (count % 2) value += '"';
        else quote = quote ? "" : '"';
        i = end;
      } else {
        value += text.slice(i,end);
        i = end - 1;
      }
    } else if (c === quote) quote = "";
    else if (!quote && (c === "'" || c === '"')) quote = c;
    else value += c;
  }
  if (quote) throw new Error("引号尚未闭合，请检查参数值。");
  if (start >= 0) tokens.push({value, start, end:text.length});
  return tokens;
}

// The guide, click targets and value conversion must agree about which
// switches the selected miner and algorithm support.
function flightCliGuideFields(schema) {
  const {kind, algorithm} = schema;
  const fields = [...schema.fields];
  if (kind === "srbminer") {
    if (algorithm === "pearlhash") fields.push({flag:"--pearl-k1",type:"boolean",title:"启用 K1，也可指定设备编号列表"});
    fields.push({flag:"--hashrate-report-interval",type:"integer",title:"算力报告间隔（秒），建议 30"});
  }
  if (kind === "pearlminer" && algorithm === "pearlhash") {
    fields.push({flag:"--startup-bench",type:"boolean",title:"启动时运行基准测试"});
  }
  if (kind === "xmrig") fields.push({flag:"--print-time",type:"integer",title:"日志间隔（秒）"});
  return fields;
}

function flightCliMatches(schema, text) {
  const tokens = flightCliTokens(text);
  const fields = new Map(flightCliGuideFields(schema).map(field => [field.flag,field]));
  const matches = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], next = tokens[i+1];
    const eq = token.value.indexOf("=");
    let flag = eq < 0 ? token.value : token.value.slice(0,eq);
    const compact = schema.kind === "xmrig" && /^-t\d+$/.test(token.value);
    if (schema.kind === "xmrig" && (compact || flag === "-t")) flag = "--threads";
    if (schema.kind === "xmrig" && flag === "-k") flag = "--keepalive";
    if (schema.kind === "onezerominer" && flag === "-i") flag = "--intensity";
    const field = fields.get(flag);
    if (!field) continue;
    let value = null, start = token.end, end = token.end;
    if (compact || eq >= 0) {
      value = token.value.slice(compact ? 2 : eq+1);
      start = compact ? text.indexOf("-t",token.start)+2 : text.indexOf("=",token.start)+1;
    } else if (next && (!next.value.startsWith("-") || /^-\d/.test(next.value))) {
      ({value,start,end} = next);
      i++;
    }
    // Quotes around a whole token, such as "--threads=4", also wrap
    // the value. Keep the closing quote outside the edit range.
    if ((compact || eq >= 0) && (text[token.start] === '"' || text[token.start] === "'")
        && text[end-1] === text[token.start]) end--;
    matches.push({field, token, value, start, end});
  }
  return matches;
}

function flightCliEdit(schema, text, flag) {
  const field = flightCliGuideFields(schema).find(row => row.flag === flag);
  if (!field) throw new Error("当前算法不支持该参数。");
  const found = flightCliMatches(schema,text).find(row => row.field.flag === flag);
  if (found && found.value !== null && found.value !== "") {
    let {start,end} = found;
    const raw = text.slice(start,end);
    if (raw.length >= 2 && ["'",'"'].includes(raw[0]) && raw.at(-1) === raw[0]) {
      start++;
      end--;
    }
    return {start,end,insert:""};
  }
  const sample = field.type === "boolean" ? "true" : "x";
  // Append on a fresh line, even if part of the current draft is selected.
  // Complete a bare switch or a flag ending in "=" in place.
  const offset = found ? found.start : text.length;
  const lead = found ? (found.value === null ? " " : "") : (text && !text.endsWith("\n") ? "\n" : "")+flag+" ";
  const start = offset+lead.length;
  return {offset,replaceEnd:found?.end ?? offset,insert:lead+sample,start,end:start+sample.length};
}

// true/false are editor conveniences. Keepalive has a real boolean argument.
// Presence-only switches must never forward a literal "true" or "false".
function normalizeFlightCliExamples(schema, text) {
  const seen = new Set(), edits = [];
  for (const {field,token,value,end} of flightCliMatches(schema,text)) {
    const flag = field.flag;
    if (value?.toLowerCase() === "x") throw new Error(`请把 ${flag} 后的 x 替换为实际值。`);
    if (field.type !== "boolean") {
      if (!field.name && !/^\d+$/.test(value || "")) throw new Error(`${flag} 需要填写整数秒数。`);
      continue;
    }
    if (seen.has(flag)) throw new Error(`${flag} 重复，请仅填写一次。`);
    seen.add(flag);
    if (value === null || field.name === "keepalive") continue;
    if (flag === "--pearl-k1" && !/^(true|false)$/i.test(value)) continue;
    if (!/^(true|false)$/i.test(value)) throw new Error(`${flag} 只接受 true 或 false，也可以只写开关名。`);
    edits.push({start:token.start,end,replacement:value.toLowerCase()==="true" ? flag : ""});
  }
  for (const {start,end,replacement} of edits.reverse()) {
    text = text.slice(0,start)+replacement+text.slice(end);
  }
  return edits.length ? text.trim() : text;
}

function formatFlightCli(schema, seed, editing) {
  const lines = [], original = {};
  for (const field of schema.fields) {
    const {name, type, flag} = field;
    let value = seed[name];
    if (type === "integer" && !Number.isSafeInteger(value)) value = null;
    if (value == null && !schema.script && !editing) value = field.default;
    if (value == null || value === "") continue;
    original[name] = value;
    if (type === "boolean") {
      if (name === "keepalive" && value === false && schema.kind === "srbminer") {
        lines.push("--keepalive false");
      } else if (name === "huge_pages" ? !value : value) {
        lines.push(name === "keepalive" && schema.kind === "srbminer" ? "--keepalive true" : flag);
      }
    } else if (!(name === "cpu_max_threads_hint" && value === 100 && !schema.script)) {
      lines.push(flag + " " + value);
    }
  }
  if (schema.script && schema.kind === "srbminer" && schema.algorithm === "pearlhash" && seed.pearl_k1 != null) {
    original.pearl_k1 = seed.pearl_k1;
    if (seed.pearl_k1) lines.push("--pearl-k1");
  }
  if (typeof seed.extra_args === "string") {
    original.extra_args = seed.extra_args;
    if (seed.extra_args) lines.push(seed.extra_args);
  } else if (!schema.script && !editing) original.extra_args = "";
  return {original, rendered:lines.join("\n").replace(/\r\n?/g,"\n")};
}

function parseFlightCli(schema, text) {
  const {kind, algorithm, fields, script} = schema;
  if (text.length > 8192 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text)) throw new Error("参数过长或包含控制字符。");
  text = normalizeFlightCliExamples(schema, text);
  if (kind === "onezerominer") {
    const result = {};
    checkOneZeroOptions(algorithm, {extra_args:text.trim()}, result);
    return result;
  }
  const tokens = flightCliTokens(text);
  const options = {}, seen = new Set();
  const names = new Map(fields.map(f => [f.flag, f]));
  if (kind === "xmrig") {
    names.set("-t", names.get("--threads"));
    names.set("-k", names.get("--keepalive"));
  }
  // A value omitted by the operator means the miner's default. The built-in
  // editor initially shows enabled keepalive explicitly, so it can be removed.
  if (!script) for (const field of fields) {
    if (field.type === "boolean") options[field.name] = field.name === "huge_pages";
    if (field.name === "cpu_max_threads_hint") options[field.name] = 100;
  }
  const removed = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], part = token.value;
    const pos = part.indexOf("=");
    const compact = kind === "xmrig" && /^-t\d+$/.test(part);
    const flag = compact ? "-t" : pos < 0 ? part : part.slice(0,pos);
    let value = compact ? part.slice(2) : pos < 0 ? null : part.slice(pos+1);
    const field = names.get(flag);
    if (!field) {
      if (/^[–—−]/.test(flag)) throw new Error("参数名请使用英文半角短横线。");
      if (flag === "--pearl-k1" && kind === "srbminer") {
        if (algorithm !== "pearlhash") throw new Error("Pearl K1 仅适用于 PearlHash 算法。");
        if (seen.has(flag)) throw new Error("--pearl-k1 重复，请仅填写一次。");
        seen.add(flag);
        const next = tokens[i+1]?.value;
        const list = value ?? (next != null && !next.startsWith("-") ? next : null);
        if (list != null && !/^[0-9]{1,2}(?:,[0-9]{1,2}){0,63}$/.test(list)) throw new Error("--pearl-k1 可单独启用，或指定英文逗号分隔的设备编号。");
      }
      if (/^--(?:cpu-threads(?:-reduce|-intensity)?|threads|cpu-max-threads-hint|no-huge-pages|disable-huge-pages|randomx-(?:use-)?1gb-pages|pause-on-battery|keepalive|extended-log)$/i.test(flag)) {
        throw new Error("当前矿工或算法不支持 "+flag+"，请核对参数。");
      }
      if (/^--(?:pool|pool-url|proxy|wallet|address|worker|user|userpass|password|pass|url|algo|algorithm(?:-cpu|-gpu)?|coin|rig-id|tls|tls-cert-sha256|config|config-file|gpu-id|devices?|gpu|gpu-(?:cclock|mclock|coffset|moffset|plimit|fan|reset-oc)\d*|api(?:-.*)?|http(?:-.*)?|log-file|startup-script|background|disable-cpu|disable-gpu|gpu-backend|cuda-variant|resource-kind|quic-wallet-mode)$/i.test(flag)
          || /^-(?:o|u|p|a|c|w|gpu)$/.test(flag) || (kind==="xmrig" && /^-[ouOpactlBk]/.test(flag))) {
        throw new Error("请勿在命令行中覆盖连接、身份、算法、选卡、接口或 OC 设置。");
      }
      continue;
    }
    const {name, title} = field;
    if (seen.has(name)) throw new Error(field.flag+" 重复，请仅填写一次。");
    seen.add(name);
    if (field.type === "boolean") {
      if (name === "keepalive") {
        if (value == null && /^(true|false)$/i.test(tokens[i+1]?.value || "")) value = tokens[++i].value;
        if (value != null && !/^(true|false)$/i.test(value)) throw new Error("--keepalive 只接受 true 或 false。");
        options[name] = value == null || value.toLowerCase() === "true";
      } else {
        if (value != null) throw new Error(flag+" 是开关，无需填写值。");
        options[name] = name !== "huge_pages";
      }
      if (tokens[i+1] && !tokens[i+1].value.startsWith("-")) throw new Error(flag+" 后面多出了参数值。");
    } else {
      if (value == null && tokens[i+1] && !tokens[i+1].value.startsWith("--")) value = tokens[++i].value;
      if (!value) throw new Error(flag+" 缺少参数值。");
      if (field.type === "integer") {
        const min = field.minimum ?? 1, max = field.maximum;
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value)<min || (max!=null && Number(value)>max)) {
          throw new Error(title+"（"+field.flag+"）请输入"+(max==null?"正整数":" "+min+"–"+max+" 的整数")+"。");
        }
        options[name] = Number(value);
      } else if (field.type === "choice") {
        const chosen = field.choices.find(v => String(v) === value);
        if (chosen === undefined) throw new Error(title+" 可选 "+field.choices.join("、")+"。");
        options[name] = chosen;
      } else options[name] = value;
    }
    if (field.type !== "boolean" && tokens[i+1] && !tokens[i+1].value.startsWith("-")) {
      throw new Error(flag+" 后面多出了参数值。");
    }
    removed.push([token.start,tokens[i].end]);
  }
  if (options.cpu_threads != null && options.cpu_threads_reduce != null) {
    throw new Error("不能同时设置 CPU 线程数和减少线程数。");
  }
  let rest = text;
  for (const [start,end] of removed.reverse()) rest = rest.slice(0,start)+rest.slice(end);
  if (removed.length || script) rest = rest.trim();
  if (rest.length > 4096) throw new Error("其余命令行参数最多 4096 个字符。");
  if (rest && !rest.trimStart().startsWith("-") && !/^["']-/.test(rest.trimStart())) throw new Error("请只填写参数，从 - 或 -- 开始，无需程序名。");
  if (rest || !script) options.extra_args = rest;
  return options;
}

function readFlightCli(elements) {
  const field = elements.extraArgs;
  const draft = flightCliDrafts.get(field);
  if (!draft?.schema) throw new Error("请重新选择矿工，再核对命令行参数。");
  // Preserve the exact representation of an old sheet (including omitted
  // defaults, explicit false, raw flags and whitespace) when only renaming it.
  if (field.value === draft.rendered) return {...draft.original};
  return parseFlightCli(draft.schema, field.value);
}

function readPresetOptions(elements, kind) {
  const options = readFlightCli(elements);
  if (kind === "pearlminer") {
    const stored = new Set((elements.type.dataset?.storedOptions || "").split(","));
    for (const [key,value] of [["gpu_backend",elements.gpuBackend.value],["cuda_variant",elements.cudaVariant.value]]) {
      if (value !== "auto" || stored.has(key)) options[key] = value;
    }
  }
  return options;
}

function validatePresetOptions(adapter, options) {
  const args = options.extra_args || "";
  if (args.length > 4096 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(args)) {
    throw new Error("额外参数过长或包含控制字符，请检查后重试。");
  }
  if (options.cpu_threads_reduce!=null && (options.cpu_threads!=null || !Number.isInteger(options.cpu_threads_reduce) || options.cpu_threads_reduce<0 || options.cpu_threads_reduce>1024)) {
    throw new Error("减少 CPU 线程数须为 0–1024，且不能同时指定线程数。");
  }
  if (options.cpu_threads_intensity!=null && ![1,2,4].includes(options.cpu_threads_intensity)) throw new Error("CPU 线程强度可选 1、2 或 4。");
  if (adapter.launch.preset==="pearlminer" && adapter.algorithm!=="pearlhash"
      && /(?:^|\s)["']?--(?:power-save|stratum-dialect|proxy|pearl[^=\s]*)(?:[\s="' ]|$)/i.test(args)) {
    throw new Error("当前算法不支持 PearlHash 专用参数，请移除后重试。");
  }
  if (adapter.launch.preset==="pearlminer" && /(?:^|\s)["']?--power-save(?:[\s="' ]|$)/i.test(args)) {
    throw new Error("Pearl Miner 脚本不允许用 --power-save 修改驱动设置。");
  }
  if (options.randomx_1gb_pages && adapter.launch.preset==="srbminer" && !["randomx","randomarq"].includes(adapter.algorithm)) {
    throw new Error("此算法不支持 RandomX 1 GB 大页。");
  }
  if ((options.pearl_k1!=null || /(?:^|\s)["']?--pearl-k1(?:[\s="' ]|$)/i.test(args)) && !(adapter.launch.preset==="srbminer" && adapter.algorithm==="pearlhash")) {
    throw new Error("Pearl K1 仅适用于 SRBMiner 的 PearlHash。");
  }
  if (options.pearl_k1 && /(?:^|\s)["']?--pearl-k1(?:[\s="' ]|$)/i.test(args)) {
    throw new Error("--pearl-k1 重复，请仅填写一次。");
  }
  if (/[\\/;$`|&<>@!^%]/.test(args) || /(?:^|\s)["']?--?(?:o|u|p|c|a|algo|algorithm|pool|url|wallet|proxy|address|worker|password|keepalive|api(?:-[a-z-]+)?|log-file|config|startup-script|gpu-(?:id|cclock|mclock|fan|plimit|reset-oc)|tls)(?:[\s="']|$)/i.test(args)) {
    throw new Error("请勿在额外参数中覆盖连接、身份、日志或受管启动设置。");
  }
  for (const [key, max] of [["cpu_threads", 1024], ["cpu_max_threads_hint", 100]]) {
    const value = options[key];
    if (value != null && (!Number.isInteger(value) || value < 1 || value > max)) {
      throw new Error(`${key === "cpu_threads" ? "CPU 线程数" : "CPU 使用百分比"}必须是 1–${max} 的整数。`);
    }
  }
  if (!Object.keys(adapter.platforms).some(platform => presetMatchesPlatform(adapter, platform, options))) {
    throw new Error("当前脚本没有匹配的原生包，请核对 GPU 后端和 CUDA 构建。");
  }
}

function syncPresetFields(elements, adapter) {
  const prefix = elements.prefix;
  const oneZero = adapter?.script_key === "onezerominer";
  const preset = oneZero ? "onezerominer" : adapter?.launch.format === "preset" ? adapter.launch.preset : "";
  const info = $(`#${prefix}ScriptInfo`);
  info.classList.toggle("hidden", !adapter);
  if (preset) info.dataset.preset = preset;
  else delete info.dataset.preset;
  if (adapter) {
    info.innerHTML = `<strong>${escapeHtml(adapter.name)} ${escapeHtml(adapter.release)}</strong>
      <span>${escapeHtml(scriptVersionText(adapter))} · ${escapeHtml(adapter.resource.toUpperCase())}</span>
      ${preset ? "" : "<small>此脚本不支持自定义参数。</small>"}`;
  }
  const pearl = preset === "pearlminer";
  const pearlHints = $$(`#${prefix}PearlGpuFields .field-hint`);
  pearlHints.forEach((hint, i) => {
    if (!hint.dataset.initial) hint.dataset.initial = hint.textContent;
    hint.textContent = !pearl ? hint.dataset.initial : i === 0
      ? "仅可选择当前绑定的后端，自动沿用各平台的原包。"
      : "手动选择仅适用于已绑定相应 CUDA 构建的 Linux 设备。";
  });
  for (const [select, key] of [[elements.gpuBackend, "gpu_backend"], [elements.cudaVariant, "cuda_variant"]]) {
    for (const option of select.options) {
      option.disabled = pearl && !Object.keys(adapter.platforms).some(os =>
        presetMatchesPlatform(adapter, os, {[key]:option.value}));
    }
  }
  $(`#${prefix}PearlGpuFields`).classList.toggle("hidden", !pearl);
  elements.gpuBackend.disabled = !pearl;
  const amd = pearl && elements.gpuBackend.value === "amd";
  if (amd) elements.cudaVariant.value = "auto";
  elements.cudaVariant.disabled = !pearl || amd;
  $(`#${prefix}CudaVariantField`).classList.toggle("hidden", amd);
  if (!adapter) {
    info.innerHTML="";
    delete info.dataset.script;
    return;
  }
  info.dataset.script=adapter.script_key;
  elements.extraArgs.disabled = !preset;
  $(`#${prefix}ExtraArgsField`).classList.toggle("hidden", !preset);
  if (preset) syncFlightCli(prefix, preset);
  else elements.extraArgs.setCustomValidity("");
}

function selectScriptProfile(elements, selectedVersion, resetVersion, preserveAlgorithm) {
  const prefix = elements.prefix || "flight";
  const current = importedByProfile(elements.type.value);
  if (!current) return null;
  const integrated = prefix === "flightSecondary" && usesIntegratedSrbDual();
  const candidates = integrated ? integratedScriptChoices(importedByProfile($("#flightMinerType").value))
    : importedMinerVersions().filter(v=>v.script_key===current.script_key);
  // Restore only within the original source, even if the other channel has the same number.
  const explicit = selectedVersion && current.origin==="github" && !selectedVersion.startsWith("github:")
    ? "github:"+selectedVersion : selectedVersion;
  const key = integrated ? $("#flightMinerVersion").value
    : explicit || (!resetVersion && elements.version.value) || versionChoice(current);
  const algorithms = candidates.filter(v=>versionChoice(v)===key);
  const desired = preserveAlgorithm ? elements.algorithm.value : current.algorithm;
  const match = algorithms.find(v=>v.algorithm===desired);
  const adapter = match || algorithms[0];
  if (!adapter || (!integrated && selectedVersion && adapter.origin!==current.origin)) return null;
  const missing = Boolean(preserveAlgorithm && desired && !match);
  const previous = elements.type.dataset;
  if (!resetVersion && previous.scriptKey===adapter.script_key && previous.scriptSha!==adapter.script_sha256) return null;
  if (previous.scriptKey===adapter.script_key && previous.currentAlgorithm && previous.currentAlgorithm!==adapter.algorithm) {
    const carried = {};
    if (adapter.script_key === "onezerominer") {
      // Keep common settings. A kernel or intensity selected for another
      // algorithm must not be silently applied to a new workload.
      let prior;
      try { prior = parseFlightCli(flightCliDrafts.get(elements.extraArgs).schema, elements.extraArgs.value); }
      catch { prior = {extra_args:elements.extraArgs.value}; }
      for (const {key} of oneZeroFields(adapter.algorithm)) {
        if (key !== "kernel" && key !== "intensity" && Object.hasOwn(prior,key)) carried[key] = prior[key];
      }
      if (prior.extra_args) carried.extra_args = prior.extra_args;
    }
    setManagedExtra(prefix,carried);
  }
  previous.scriptKey=adapter.script_key;
  previous.scriptSha=adapter.script_sha256;
  previous.scriptResource=adapter.resource;
  previous.currentAlgorithm=adapter.algorithm;
  elements.type.selectedOptions[0].value=adapter.miner_profile;
  elements.type.value=adapter.miner_profile;
  previous.currentProfile=adapter.miner_profile;
  elements.version.innerHTML=scriptReleaseOptions(candidates);
  if (elements.version.dataset) elements.version.dataset.renderedVersions=elements.version.innerHTML;
  elements.version.value=key;
  elements.version.disabled=integrated || candidates.every(v=>versionChoice(v)===key);
  elements.algorithm.innerHTML=(missing ? '<option value="">请重新选择算法</option>' : '') + algorithms.map(a=>
    `<option value="${escapeHtml(a.algorithm)}">${escapeHtml(a.algorithm)} · ${escapeHtml(a.resource.toUpperCase())}</option>`).join("");
  elements.algorithm.value=missing ? "" : adapter.algorithm;
  elements.algorithm.disabled=!missing && algorithms.length<2;
  elements.algorithm.setCustomValidity?.(missing ? "原算法不支持所选版本，请重新选择。" : "");
  return adapter;
}

function syncImportedLeg(elements, selectedVersion, resetVersion, preserveAlgorithm) {
  const prefix = elements.prefix;
  const profile=elements.type.value;
  const imported=profile.startsWith("imported-");
  const secondary=$("#flightSecondaryEnabled");
  if (prefix === "flight") {
    const canDual = !imported || importedByProfile(profile)?.launch.preset === "srbminer";
    secondary.disabled = !canDual;
    secondary.closest(".flight-editor-add-row")?.classList.toggle("hidden", !canDual);
    if (!canDual && secondary.checked) setSecondaryEnabled(false);
    $("#flightSecondaryHint").textContent = imported
      ? "同一进程运行两个算法，或选择独立第二矿工。需 Agent 0.9.8 及以上。"
      : "可使用受支持矿工的同进程双挖，或启动第二个独立托管矿工进程。";
  }
  $(`#${prefix}PoolPassword`).disabled=false;
  const hint=$(`#${prefix}PackageHint`);
  if (hint.dataset.original==null) hint.dataset.original=hint.textContent;
  hint.textContent=imported?"设备按系统使用已绑定的原包。":hint.dataset.original;
  const field=$(`#${prefix}AlgorithmField`);
  const algorithmHint=field.querySelector("small");
  if (algorithmHint.dataset.original==null) algorithmHint.dataset.original=algorithmHint.textContent;
  if (imported) $(`#${prefix}SoftwareGrid`).append(field);
  else {
    $(`#${prefix}Advanced .inline-grid`).prepend(field);
    algorithmHint.textContent=algorithmHint.dataset.original;
  }
  $(`#${prefix}SoftwareGrid`).classList.toggle("script-choice",imported);
  if (!imported) {
    for (const key of ["imported","scriptSha","scriptKey","scriptResource","currentAlgorithm"]) delete elements.type.dataset[key];
    delete elements.version.dataset.renderedVersions;
    elements.version.disabled=false;
    elements.algorithm.setCustomValidity("");
    syncPresetFields(elements,null);
    return false;
  }
  elements.type.dataset.imported="true";
  const oldAlgorithm=elements.type.dataset.currentAlgorithm;
  const oldCoin=elements.coin.value;
  const adapter=selectScriptProfile(elements,selectedVersion,resetVersion,preserveAlgorithm);
  elements.version.dataset.catalogMissing=String(!adapter);
  if (!adapter) {
    syncPresetFields(elements,null);
    elements.version.disabled=elements.algorithm.disabled=true;
    const waiting=(state.minerScripts || []).find(row=>"imported-empty-"+row.key===profile);
    elements.version.innerHTML=`<option>${escapeHtml(selectedVersion || "暂无可用版本")}</option>`;
    elements.algorithm.innerHTML='<option value="">暂无可用算法</option>';
    elements.algorithm.setCustomValidity("");
    $(`#${prefix}MinerVersionHint`).textContent=waiting ? scriptVersionText(waiting) : "适配脚本不可用或已更新，请重新打开。";
    hint.textContent=waiting ? catalogStatus(waiting) || "请刷新目录或先绑定适用原包。" : "请核对软件库。";
    elements.wallet.setCustomValidity("请重新核对适配脚本");
    syncFlightCoin(prefix);
    renderManagedVersionCompatibility(prefix);
    return true;
  }
  // Independent GPU assignment is resolved only after both legs are selected.
  if (!secondary.checked || usesIntegratedSrbDual()) elements.devices.value="";
  elements.devices.disabled=true;
  const coins=adapter.coins;
  algorithmHint.textContent=elements.algorithm.value?"支持币种 "+coins.join(" / "):"此版本不支持原算法，请重新选择。";
  const walletCoin=()=>elements.wallet.selectedOptions[0]?.dataset.coin?.toUpperCase();
  if (!coins.includes(walletCoin()) && !selectedVersion) {
    const option=[...elements.wallet.options].find(o=>coins.includes(o.dataset.coin?.toUpperCase()));
    elements.wallet.value=option?.value || "";
  }
  elements.wallet.setCustomValidity(coins.includes(walletCoin()) ? "" : "请选择 "+coins.join(" / ")+" 钱包");
  syncFlightCoin(prefix);
  if (!selectedVersion && oldAlgorithm && oldAlgorithm!==adapter.algorithm
      && (oldCoin!==elements.coin.value || scriptPoolReason(adapter,$(`#${prefix}Pool`).value))) {
    $(`#${prefix}SavedPool`).value="";
    $(`#${prefix}Pool`).value="";
    $(`#${prefix}PoolPassword`).value=adapter.launch.flags.password ? "x" : "";
    delete $(`#${prefix}PoolPassword`).dataset.dirty;
  }
  syncPresetFields(elements, adapter);
  syncManagedExecutionMode(prefix);
  syncFlightGpuOcVisibility();
  $(`#${prefix}DeviceIndicesHint`).textContent = "适配脚本由矿工选择设备，无法在此指定编号。";
  $(`#${prefix}MinerVersionHint`).textContent = adapter ? scriptVersionText(adapter) : "此适配暂不可用";
  $(`#${prefix}ExecutionModeHint`).textContent = "按目标系统选择 Windows 或 Linux x64 原生软件包。";
  const password = !!adapter?.launch?.flags?.password;
  $(`#${prefix}PoolPasswordField`).classList.toggle("hidden", !password);
  $(`#${prefix}PoolPassword`).disabled = !password;
  if (!password) $(`#${prefix}PoolPassword`).value = "";
  $(`#${prefix}PoolLabelText`).textContent = "矿池地址";
  const pf=adapter.launch.preset==="pearlminer";
  $(`#${prefix}Pool`).placeholder = pf && adapter.algorithm==="proxima" ? "pearl://pool.example.test:3333"
    : pf && adapter.algorithm==="tenrai" ? "stratum+tls://pool.example.test:4444" : "stratum+tcp://pool.example.test:3333";
  $(`#${prefix}PoolHint`).textContent=scriptPoolHint(adapter);
  renderManagedVersionCompatibility(prefix);
  syncManagedProtocolUI(prefix);
  return true;
}

function scriptPoolReason(adapter, pool) {
  const scheme = String(pool || "").trim().match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1]?.toLowerCase();
  const preset = adapter?.launch?.preset;
  let allowed=["stratum+tcp","stratum+ssl","stratum","tcp","ssl","pearl"];
  if (adapter?.script_key === "onezerominer") allowed=["stratum+tcp","stratum+ssl","stratum+tls","tcp","ssl"];
  if (preset==="srbminer") allowed=["stratum+tcp","stratum+ssl","stratum+tls"];
  if (preset==="xmrig") allowed=["stratum+tcp","stratum+ssl","stratum+tls"];
  if (preset==="pearlminer") {
    allowed=({proxima:["pearl"],quantus:["pearl","stratum+tcp","stratum+ssl","stratum+tls"],
              tenrai:["stratum+tls","stratum+ssl"],pearlhash:["pearl","stratum+tcp","stratum+ssl"]})[adapter.algorithm] || [];
  }
  return allowed.includes(scheme) ? "" : "请使用当前算法支持的协议 "+allowed.map(s=>s+"://").join("、");
}

function scriptPoolHint(adapter) {
  if (adapter.script_key === "onezerominer") {
    return "OneZeroMiner 单挖使用 Stratum 矿池。PEARL 请选 Stratum 地址，不支持 pearl:// 原生协议。";
  }
  switch (adapter.launch.preset) {
    case "pearlminer": {
      const native="PF 原生地址请填 pearl://pool.example.test:3333，由程序自动协商协议。";
      if (adapter.algorithm==="proxima") return native+"钱包地址为 0x 加 64 位十六进制字符。";
      if (adapter.algorithm==="tenrai") return "仅支持 stratum+tls:// 或 stratum+ssl://，请使用加密端口。";
      if (adapter.algorithm==="quantus") return native+"指定 Stratum 时可用 tcp、ssl 或 tls。";
      return native+"也支持 stratum+tcp:// 与 stratum+ssl://。";
    }
    case "srbminer": return "支持 stratum+tcp://、stratum+ssl:// 和 stratum+tls://，请按矿池提供的协议填写。";
    case "xmrig": return "支持 stratum+tcp://、stratum+ssl:// 和 stratum+tls://，请填写域名和端口。";
    default: return adapter.launch.flags.password ? "请确认脚本支持当前协议，密码按启动参数传递。" : "此脚本不传递矿池密码。";
  }
}

function buildImportedLeg(elements) {
  const adapter = importedByProfile(elements.type.value);
  if (!adapter || versionChoice(adapter) !== elements.version.value || adapter.algorithm !== elements.algorithm.value
      || adapter.script_sha256 !== elements.type.dataset.scriptSha || elements.version.dataset?.catalogMissing === "true") {
    throw new Error("适配版本已变化，请关闭后重新核对软件库。");
  }
  const prefix = elements.prefix || "flight";
  const dual = $("#flightSecondaryEnabled").checked;
  if (elements.executionMode.value !== "native" || (dual &&
      (adapter.launch.format !== "preset" || (prefix === "flight" && adapter.launch.preset !== "srbminer")))) {
    throw new Error("脚本双挖需要 SRBMiner 原生主矿工。");
  }
  const pool = $(`#${prefix}Pool`).value.trim();
  const poolError=scriptPoolReason(adapter,pool);
  if (poolError) throw new Error(poolError);
  const coin=elements.wallet.selectedOptions[0]?.dataset.coin?.toUpperCase() || "";
  if (!adapter.coins.includes(coin)) throw new Error("请为该算法选择 "+adapter.coins.join(" / ")+" 钱包。");
  if (adapter.launch.preset==="pearlminer" && adapter.algorithm==="proxima"
      && !/^0x[0-9a-fA-F]{64}$/.test(state.wallets?.find(w=>w.id===elements.wallet.value)?.address || "")) {
    throw new Error("Proxima 需要以 0x 开头、后接 64 位十六进制字符的钱包。");
  }
  const options = adapter.script_key === "onezerominer" ? readFlightCli(elements)
    : adapter.launch.format === "preset" ? readPresetOptions(elements, adapter.launch.preset) : {};
  if (adapter.script_key === "onezerominer") checkOneZeroOptions(adapter.algorithm, options);
  else if (adapter.launch.format === "preset") validatePresetOptions(adapter, options);
  return {
    miner_type:"imported", miner_version:adapter.release, miner_profile:adapter.miner_profile,
    ...(adapter.catalogued ? {script_origin:adapter.origin,script_key:adapter.script_key,script_sha256:adapter.script_sha256} : {}),
    miner_package_id:null, execution_mode:"native", algorithm:adapter.algorithm,
    coin,
    wallet_id:elements.wallet.value, pool_url:pool,
    pool_password:adapter.launch?.flags?.password ? $(`#${prefix}PoolPassword`).value : "",
    device_indices:dual && !elements.devices.disabled ? parseDeviceIndices(`#${prefix}DeviceIndices`, "GPU 索引") : [],
    extra_config:options,
  };
}

function scriptCandidatePlatforms(pkg, script) {
  if (pkg.source_type !== "uploaded" || pkg.origin==="github" || pkg.retired || pkg.storage_missing || pkg.available === false
      || !/^[0-9a-f]{64}$/.test(pkg.sha256) || !["zip","tar.gz"].includes(pkg.archive_type)
      || pkg.script_bindings?.length || !pkg.version) return [];
  const platform = pkg.archive_type === "zip" ? "windows" : "linux";
  if (!pkg.managed_miner_type) return !pkg.managed_os_family && !pkg.managed_variant
      && (!pkg.managed_channel || pkg.managed_channel==="stable") && script.platforms.includes(platform) ? [platform] : [];
  const os = pkg.managed_os_family;
  if (!script.platforms.includes(os) || script.handler !== pkg.managed_miner_type
      || !["test","stable"].includes(pkg.managed_channel)
      || pkg.archive_type !== (os === "windows" ? "zip" : "tar.gz")) return [];
  if (script.handler === "pearlminer" && os === "linux") {
    const entry = script.entrypoints[os];
    if (pkg.managed_variant !== (entry === "miner" ? "amd" : "nvidia")) return [];
  } else if (pkg.managed_variant) return [];
  return [os];
}

function scriptCurrent(view) {
  return !!view && state.scriptView === view && state.authEpoch === view.epoch;
}

function closeScriptDialog() {
  state.scriptView = null;
  const dialog = $("#minerScriptDialog");
  if (dialog?.open) dialog.close();
  $("#minerScriptForm")?.reset();
}

function openScriptDialog(key = "") {
  const isAdmin = state.user?.role === "admin";
  if (state.scriptView?.pending || (!isAdmin && !key)) return;
  const script = key && state.minerScripts.find(s => s.key === key);
  if (key && (!script || state.minerScriptsStale || state.minerPackageCatalogStale)) return toast("请刷新软件库后再试。","error");
  const dialog = $("#minerScriptDialog");
  const view = {script,epoch:state.authEpoch,pending:false,candidates:[]};
  state.scriptView = view;
  $("#minerScriptForm").reset();
  $("#scriptDialogTitle").textContent = script ? script.name : "上传适配脚本";
  $("#scriptDialogKicker").textContent = script ? "适配脚本 · v"+script.script_version : "矿工软件库";
  $("#minerScriptError").textContent = "";
  $("#scriptUploadPane").classList.toggle("hidden",!!script);
  $("#scriptBindPane").classList.toggle("hidden",!script);
  $("#scriptCandidates").classList.toggle("hidden",!isAdmin);
  $("#submitMinerScript").classList.toggle("hidden",!isAdmin);
  $("#submitMinerScript").textContent = script ? "绑定所选原包" : "确认上传";
  $("#submitMinerScript").disabled = true;
  $("#removeMinerScript").classList.toggle("hidden",!script || !isAdmin || !!script.bindings.length);
  $("#cancelMinerScript").textContent = script ? "完成" : "取消";
  for (const button of $$("#minerScriptForm button, #minerScriptForm input")) {
    if (button.id !== "submitMinerScript") button.disabled=false;
  }
  if (script) {
    const esc = escapeHtml;
    const occupied = new Set(state.minerScripts.flatMap(s=>s.bindings.map(b=>b.package_id)));
    const versions = importedMinerVersions();
    $("#scriptMetadata").innerHTML = script.platforms.map(os =>
      `<span>${scriptPlatformLabel(os)} <code>${esc(script.entrypoints[os])}</code></span>`).join("")
      + `<small>${esc(script.algorithms.map(a=>a.name).join(" · "))}</small>`
      + (script.versions?.some(v=>v.origin==="github") ? '<small>飞行表可直接选 GitHub 版本，无需提前上传原包。</small>' : "");
    $("#scriptCurrentPackages").innerHTML = script.bindings.map((b,i) => {
      const pkg = state.minerPackages.find(p=>p.id===b.package_id);
      const linked = versions.filter(row=>row.script_key===key && row.release===b.release && row.origin===(b.origin || "local") && row.platforms[b.platform]);
      const used = state.flightSheets.some(sheet => linked.some(v=>v.miner_profile===sheet.miner_profile));
      const label = !pkg || pkg.storage_missing || pkg.available===false ? "原包不可用" : used ? "飞行表使用中" : "已绑定";
      return `<div class="script-bind-row">
        <div><strong>${scriptPlatformLabel(b.platform)} · ${esc(b.release)} · ${b.origin==="github" && !b.prerelease && b.label==="官方" ? "官方" : "测试"}</strong>
          <small>${esc(pkg?.original_filename || pkg?.name || label)}</small></div>
        <span class="script-bind-tag">${label}</span>
        ${isAdmin ? `<button class="text-button danger-text" type="button" data-unbind="${i}"${used?" disabled":""}>解除</button>` : ""}
      </div>`;
    }).join("") || '<p class="field-hint">尚未选择原包。</p>';
    view.candidates = state.minerPackages.filter(pkg=>!occupied.has(pkg.id)).flatMap(pkg=>{
      const platforms = scriptCandidatePlatforms(pkg,script).filter(os=>!script.bindings.some(b=>b.origin!=="github" && b.release===pkg.version && b.platform===os));
      return platforms.length ? [{pkg,platforms}] : [];
    });
    $("#scriptCandidateRows").innerHTML = isAdmin ? view.candidates.map(({pkg,platforms},i) =>
      `<div class="script-bind-row">
        <label><input type="checkbox" value="${i}"><span><strong>${esc(pkg.name)} · ${esc(pkg.version)}</strong>
          <small>${esc(pkg.original_filename || pkg.id)} · ${esc(pkg.sha256.slice(0,10))}…</small></span></label>
        <select aria-label="${esc(pkg.name)} ${esc(pkg.version)} 对应平台"${platforms.length===1 ? " disabled" : ""}>
          ${platforms.length>1 ? '<option value="">选择平台</option>' : ""}
          ${platforms.map(os=>`<option value="${os}">${scriptPlatformLabel(os)}</option>`).join("")}
        </select></div>`).join("") : "";
    $("#scriptNoCandidate").classList.toggle("hidden",!!view.candidates.length);
  }
  dialog.showModal();
}

function selectedScriptBindings(view) {
  const rows = $$("#scriptCandidateRows input:checked");
  if (!rows.length || rows.length>32) throw new Error("每次可选择 1–32 个原包。");
  const seen = new Set();
  return rows.map(box=>{
    const {pkg,platforms} = view.candidates[Number(box.value)];
    const os = box.closest(".script-bind-row").querySelector("select").value;
    if (!platforms.includes(os)) throw new Error("请为每个勾选的原包选择平台。");
    const current = state.minerPackages.find(x=>x.id===pkg.id);
    if (!current || current.sha256!==pkg.sha256 || current.version!==pkg.version
        || state.minerScripts.some(s=>s.bindings.some(b=>b.package_id===pkg.id))
        || !scriptCandidatePlatforms(current,view.script).includes(os)) throw new Error("原包已变化，请关闭后重新核对。");
    const slot = os+"/"+pkg.version;
    if (seen.has(slot)) throw new Error("同一版本的同一平台只能选一个原包。");
    seen.add(slot);
    return {package_id:pkg.id,platform:os,sha256:pkg.sha256};
  });
}

async function submitScriptAction(action,index) {
  const view=state.scriptView;
  if (!scriptCurrent(view) || view.pending || state.user?.role!=="admin") return;
  const script=view.script;
  const error=$("#minerScriptError");
  error.textContent="";
  try {
    let path="/api/miner-scripts";
    let options={method:"POST"},prompt,message;
    if (action==="upload" && !script) {
      const file=$("#minerScriptFile").files[0];
      if (!file || !/\.zip$/i.test(file.name) || file.size<1 || file.size>65536) throw new Error("请上传不超过 64 KiB 的 ZIP 脚本包。");
      options.body=file;
      options.headers={"Content-Type":"application/octet-stream"};
      path+="/upload";
      prompt=`确认上传“${file.name}”？同标识的更高版本将替换该脚本并重新校验关联原包。不会向设备下发任务。`;
      message="脚本包已核验";
    } else {
      const current=state.minerScripts.find(s=>s.key===script?.key);
      if (state.minerScriptsStale || state.minerPackageCatalogStale || !current || current.script_sha256!==script.script_sha256
          || JSON.stringify(current.bindings)!==JSON.stringify(script.bindings)) throw new Error("脚本或绑定已变化，请关闭后重新核对。");
      path+="/"+encodeURIComponent(script.key);
      if (action==="delete" && !script.bindings.length) {
        options.method="DELETE";
        path+="?script_sha256="+encodeURIComponent(script.script_sha256);
        prompt=`确认删除未绑定的脚本“${script.name}”？已登记的原包不会被删除。`;
        message="已删除适配脚本";
      } else {
        if (!["bind","unbind"].includes(action)) throw new Error("请重新核对操作。");
        const bindings=action==="bind"?selectedScriptBindings(view):[script.bindings[index]].map(({package_id,platform,sha256,origin})=>({package_id,platform,sha256,...(origin==="github"?{origin}:{})}));
        path+="/"+action;
        options.body={script_sha256:script.script_sha256,bindings};
        prompt=action==="bind"?`确认将 ${bindings.length} 个原包绑定到“${script.name}”？不会下发到设备。`:
          `确认解除“${script.name}”的 ${scriptPlatformLabel(bindings[0].platform)} ${script.bindings[index].release} 绑定？保留原包。`;
        message=action==="bind"?"已绑定原包":"已解除绑定，原包已保留";
      }
    }
    if (!window.confirm(prompt) || !scriptCurrent(view) || state.user?.role!=="admin") return;
    view.pending=true;
    const enabled=$$("#minerScriptForm button:enabled, #minerScriptForm input:enabled, #minerScriptForm select:enabled");
    enabled.forEach(el=>{el.disabled=true;});
    try {
      const result=await api(path,options);
      if (!scriptCurrent(view)) return;
      const confirmed = action==="delete" ? result?.status==="deleted"
        : !!result?.key && !!result?.script_version && Array.isArray(result.bindings)
        && (action==="upload" || (result.key===script.key && result.script_sha256===script.script_sha256 &&
            options.body.bindings.every(b=>result.bindings.some(r=>r.package_id===b.package_id && r.sha256===b.sha256 && r.platform===b.platform)===(action==="bind"))));
      if (!confirmed) throw new Error("未确认操作结果，请刷新后核对。");
      closeScriptDialog();
      state.minerScriptsStale=true;
      // A refresh that started before the mutation may still hold the old pair
      // of package and script responses. Replace it with a single fresh read.
      if (state.refreshing && state.refreshController) {
        state.refreshId++;
        state.refreshController.abort();
        state.refreshing=false;
        state.refreshController=null;
      }
      toast(action==="upload"?message+" · "+result.name+" v"+result.script_version:message);
      await refreshAll(false);
    } finally {
      if (scriptCurrent(view)) {
        view.pending=false;
        enabled.forEach(el=>{el.disabled=false;});
      }
    }
  } catch (e) {
    if (scriptCurrent(view)) error.textContent=e.message || "操作失败，请刷新后核对。";
  }
}

function bindScriptLibrary() {
  $("#uploadMinerScript").addEventListener("click",()=>openScriptDialog());
  $("#minerScriptList").addEventListener("click",event=>{
    const key=event.target.closest("[data-manage-script]")?.dataset.manageScript;
    if (key) openScriptDialog(key);
  });
  $("#minerScriptForm").addEventListener("submit",event=>{
    event.preventDefault();
    submitScriptAction(state.scriptView?.script?"bind":"upload");
  });
  $("#minerScriptDialog").addEventListener("cancel",event=>{
    event.preventDefault();
    if (!state.scriptView?.pending) closeScriptDialog();
  });
  for (const id of ["closeMinerScript","cancelMinerScript"]) $("#"+id).addEventListener("click",()=>{if(!state.scriptView?.pending)closeScriptDialog();});
  $("#minerScriptFile").addEventListener("change",event=>{$("#submitMinerScript").disabled=!event.target.files.length;});
  $("#removeMinerScript").addEventListener("click",()=>submitScriptAction("delete"));
  $("#scriptCurrentPackages").addEventListener("click",event=>{
    const button=event.target.closest("button[data-unbind]");
    if (button && !button.disabled) submitScriptAction("unbind",Number(button.dataset.unbind));
  });
  $("#scriptPackageQuery").addEventListener("input",event=>{
    const query=event.target.value.trim().toLowerCase();
    let found=false;
    for (const row of $$("#scriptCandidateRows .script-bind-row")) {
      row.hidden=!row.querySelector("label").textContent.toLowerCase().includes(query);
      if (!row.hidden) found=true;
    }
    $("#scriptNoCandidate").classList.toggle("hidden",found);
  });
  $("#scriptCandidateRows").addEventListener("change",event=>{
    if (event.target.matches("select")) event.target.closest(".script-bind-row").querySelector("input").checked=!!event.target.value;
    const count=$$("#scriptCandidateRows input:checked").length;
    $("#submitMinerScript").disabled=!count;
    $("#submitMinerScript").textContent=count?"绑定所选原包（"+count+"）":"绑定所选原包";
  });
}

function openMinerPackageDialog() {
  state.minerPackageOpening = {};
  $("#createMinerPackageButton").disabled = false;
  $("#createMinerPackageButton").textContent = "保存软件包";
  $("#minerPackageForm").reset();
  $("#minerPackageError").textContent = "";
  populateMinerPackageManagedTypeSelect();
  syncMinerPackageSource("upload");
  $("#minerPackageDialog").showModal();
}

function openAgentReleaseDialog() {
  if (state.user?.role !== "admin") return;
  $("#agentReleaseForm").reset();
  $("#agentReleaseError").textContent = "";
  syncAgentReleasePlatform();
  $("#agentReleaseDialog").showModal();
  $("#agentReleaseForm").scrollTop = 0;
}

function syncAgentReleasePlatform() {
  const platform = $("#agentReleasePlatform").value;
  const isLinux = platform === "linux";
  const file = $("#agentReleaseFile");
  file.value = "";
  $("#agentReleaseFileName").textContent = "尚未选择文件";
  file.accept = isLinux
    ? ".tar.gz,application/gzip,application/x-gzip"
    : ".zip,application/zip,application/x-zip-compressed";
  $("#agentReleaseArchiveLabel").value = isLinux
    ? "TAR.GZ（Linux 在线更新包）"
    : "ZIP（Windows 便携版）";
  $("#agentReleaseArchiveHint").textContent = isLinux
    ? "只能上传专用 OnlineUpdate 包；清单和实际载荷必须仅包含可执行 RigPilotAgent，不能混入安装、服务或更新器脚本。"
    : "包内必须包含 RigPilotAgent.exe 与 Windows 在线更新所需文件。";
  $("#agentReleaseFileHint").textContent = isLinux
    ? "选择文件名以 .tar.gz 结尾的 Linux x64 OnlineUpdate 包；控制端不会解压到文件系统。"
    : "选择 Windows x64 便携版 ZIP；控制端会校验结构、大小和安全路径。";
}

async function uploadAgentRelease() {
  if (state.user?.role !== "admin") return;
  const button = $("#uploadAgentReleaseButton");
  const errorElement = $("#agentReleaseError");
  const version = $("#agentReleaseVersion").value.trim();
  const platform = $("#agentReleasePlatform").value;
  const file = $("#agentReleaseFile").files[0];
  const notes = $("#agentReleaseNotes").value.trim();
  errorElement.textContent = "";
  if (!file) {
    errorElement.textContent = platform === "linux"
      ? "请选择 Linux x64 OnlineUpdate TAR.GZ。"
      : "请选择 Windows x64 便携版 ZIP。";
    return;
  }
  const expectedSuffix = platform === "linux" ? ".tar.gz" : ".zip";
  if (!file.name.toLowerCase().endsWith(expectedSuffix)) {
    errorElement.textContent = `所选平台的被控端版本必须是 ${expectedSuffix} 文件。`;
    return;
  }
  if (file.size <= 0) {
    errorElement.textContent = "不能上传空文件。";
    return;
  }
  const query = new URLSearchParams({
    version,
    platform,
    architecture: "x86_64",
    file_name: file.name,
    notes,
  });
  button.disabled = true;
  const originalText = button.textContent;
  button.textContent = "正在上传并校验…";
  try {
    await api(`/api/agent-releases/upload?${query.toString()}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: file,
      timeoutMs: LARGE_UPLOAD_TIMEOUT_MS,
    });
    $("#agentReleaseDialog").close();
    toast(`RigPilot Agent ${version} ${platform === "linux" ? "Linux" : "Windows"} 包已上传并保存；未向设备下发`);
    await refreshAll(true);
  } catch (error) {
    errorElement.textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
}

function syncMinerPackageSource(source = null) {
  const selected = source || $('input[name="minerPackageSource"]:checked')?.value || "upload";
  $$('input[name="minerPackageSource"]').forEach((radio) => { radio.checked = radio.value === selected; });
  const uploadFields = $("#minerPackageUploadFields");
  const importFields = $("#minerPackageImportFields");
  const urlInput = $("#minerPackageUrl");
  uploadFields.classList.toggle("hidden", selected !== "upload");
  importFields.classList.toggle("hidden", selected !== "import");
  urlInput.disabled = selected !== "import";
  urlInput.required = selected === "import";
  syncMinerPackageClassification();
}

function minerPackagePlatformSupported(adapter, osFamily) {
  return (Array.isArray(adapter?.platforms) ? adapter.platforms : [])
    .some((platform) => String(platform?.os_family || "") === osFamily);
}

function minerPackageDualPlatformAvailable() {
  const managedType = $("#minerPackageManagedType").value;
  if (!managedType) return false;
  const source = $('input[name="minerPackageSource"]:checked')?.value || "upload";
  if (source !== "upload") return false;
  const adapter = minerAdapterDefinition(managedType);
  return Boolean(adapter
    && minerPackagePlatformSupported(adapter, "windows")
    && minerPackagePlatformSupported(adapter, "linux"));
}

function minerPackageDualPlatformEnabled() {
  return minerPackageDualPlatformAvailable() && $("#minerPackageDualPlatform")?.checked === true;
}

function syncMinerPackageDualPlatform() {
  const toggle = $("#minerPackageDualPlatform");
  if (!toggle) return;
  const available = minerPackageDualPlatformAvailable();
  if (!available) toggle.checked = false;
  $("#minerPackageDualPlatformField").classList.toggle("hidden", !available);
  const dual = minerPackageDualPlatformEnabled();
  $("#minerPackageManagedOsField").classList.toggle("hidden", dual);
  $("#minerPackageArchiveField").classList.toggle("hidden", dual);
  $("#minerPackageSingleFileField").classList.toggle("hidden", dual);
  const singleFile = $("#minerPackageFile");
  const singleUpload = !dual && $('input[name="minerPackageSource"]:checked')?.value === "upload";
  singleFile.disabled = !singleUpload;
  singleFile.required = singleUpload;
  $("#minerPackageDualFileFields").classList.toggle("hidden", !dual);
  for (const id of ["minerPackageFileWindows", "minerPackageFileLinux"]) {
    const input = $(`#${id}`);
    input.disabled = !dual;
    input.required = dual;
  }
}

function validateMinerPackageFilename(filename, archiveType) {
  const lowerName = String(filename || "").toLowerCase();
  const matches = archiveType === "zip"
    ? lowerName.endsWith(".zip")
    : lowerName.endsWith(".tar.gz") || lowerName.endsWith(".tgz");
  if (!matches) throw new Error(archiveType === "zip" ? "请选择 .zip 文件。" : "请选择 .tar.gz 或 .tgz 文件。");
}

function minerPackageManagedMetadata() {
  const managedType = $("#minerPackageManagedType").value;
  if (!managedType) return null;
  const managedOsFamily = $("#minerPackageManagedOsFamily").value;
  const metadata = {
    managed_miner_type: managedType,
    managed_os_family: managedOsFamily,
    managed_channel: "test",
  };
  if (managedType === "pearlminer" && managedOsFamily === "linux") {
    metadata.managed_variant = $("#minerPackageManagedVariant").value;
  }
  return metadata;
}

function syncMinerPackageClassification({ syncArchive = true } = {}) {
  const nameInput = $("#minerPackageName");
  const metadata = minerPackageManagedMetadata();
  const classified = Boolean(metadata);
  const dual = minerPackageDualPlatformEnabled();
  const standardName = classified ? minerPackageTypeLabel(metadata.managed_miner_type) : "";
  const previousManagedName = nameInput.dataset.managedName || "";
  $("#minerPackageManagedFields").classList.toggle("hidden", !classified);
  $("#minerPackageManagedOsFamily").disabled = !classified || dual;
  $("#minerPackageArchiveType").disabled = dual;
  const showVariant = Boolean(classified && metadata.managed_miner_type === "pearlminer" && (dual || metadata.managed_os_family === "linux"));
  $("#minerPackageManagedVariantField").classList.toggle("hidden", !showVariant);
  $("#minerPackageManagedVariant").disabled = !showVariant;
  $("#minerPackageManagedChannelLabel").value = classified ? "测试版" : "普通自定义包";
  if (classified) {
    nameInput.value = standardName;
    nameInput.readOnly = true;
    nameInput.dataset.managedName = standardName;
    $("#minerPackageNameHint").textContent = `名称由矿工类别固定为 ${standardName}，避免同一软件被拆成多个类别。`;
    if (syncArchive) {
      $("#minerPackageArchiveType").value = metadata.managed_os_family === "windows" ? "zip" : "tar.gz";
    }
  } else {
    if (previousManagedName && nameInput.value === previousManagedName) nameInput.value = "";
    nameInput.readOnly = false;
    delete nameInput.dataset.managedName;
    $("#minerPackageNameHint").textContent = "普通自定义包可自行填写；不会直接作为命令执行。";
  }
  syncMinerPackageDualPlatform();
  renderMinerPackageLimits();
}

async function createMinerPackage() {
  const button = $("#createMinerPackageButton");
  if (button.disabled) return;
  const authEpoch = state.authEpoch;
  const opening = state.minerPackageOpening;
  const current = () => state.authEpoch === authEpoch && state.minerPackageOpening === opening;
  const errorElement = $("#minerPackageError");
  const source = $('input[name="minerPackageSource"]:checked')?.value || "upload";
  const dual = source === "upload" && minerPackageDualPlatformEnabled();
  const metadata = minerPackageManagedMetadata();
  const name = $("#minerPackageName").value.trim();
  const version = $("#minerPackageVersion").value.trim();
  const archiveType = $("#minerPackageArchiveType").value;
  const note = $("#minerPackageNote").value.trim();
  errorElement.textContent = "";
  let dualPlans = null;
  try {
    if (dual) {
      const managedType = $("#minerPackageManagedType").value;
      const windowsFile = $("#minerPackageFileWindows").files[0];
      const linuxFile = $("#minerPackageFileLinux").files[0];
      if (!windowsFile) throw new Error("请选择 Windows .zip 测试包文件。");
      if (!linuxFile) throw new Error("请选择 Linux .tar.gz 或 .tgz 测试包文件。");
      validateMinerPackageFilename(windowsFile.name, "zip");
      validateMinerPackageFilename(linuxFile.name, "tar.gz");
      validateMinerPackageUploadSize(windowsFile, managedType);
      validateMinerPackageUploadSize(linuxFile, managedType);
      dualPlans = [
        { label: "Windows", osFamily: "windows", archive: "zip", file: windowsFile },
        { label: "Linux", osFamily: "linux", archive: "tar.gz", file: linuxFile,
          variant: managedType === "pearlminer" ? $("#minerPackageManagedVariant").value : null },
      ];
    } else {
      if (metadata) {
        const expectedArchive = metadata.managed_os_family === "windows" ? "zip" : "tar.gz";
        if (archiveType !== expectedArchive) {
          throw new Error(`${metadata.managed_os_family === "windows" ? "Windows" : "Linux"} 归类测试包必须使用 ${expectedArchive.toUpperCase()} 格式。`);
        }
      }
      if (source === "upload") {
        const file = $("#minerPackageFile").files[0];
        if (!file) throw new Error("请选择要上传的软件包文件。");
        validateMinerPackageFilename(file.name, archiveType);
        validateMinerPackageUploadSize(file, metadata?.managed_miner_type || "");
      } else {
        const parsedUrl = new URL($("#minerPackageUrl").value.trim());
        if (parsedUrl.protocol !== "https:") throw new Error("导入地址必须使用 HTTPS。");
        if (parsedUrl.username || parsedUrl.password || parsedUrl.hash) throw new Error("导入地址不能包含账号、密码或 # 片段。");
        if (!parsedUrl.pathname || parsedUrl.pathname.endsWith("/")) throw new Error("导入地址必须指向具体的软件包文件。");
        validateMinerPackageFilename(parsedUrl.pathname, archiveType);
      }
    }
  } catch (error) {
    errorElement.textContent = error instanceof TypeError ? "请输入完整有效的 HTTPS 文件地址。" : error.message;
    return;
  }
  button.disabled = true;
  const originalButtonText = button.textContent;
  button.textContent = dual ? "正在上传 1/2（Windows）…" : (source === "upload" ? "正在上传…" : "正在导入…");
  try {
    if (dual) {
      const managedType = $("#minerPackageManagedType").value;
      const results = [];
      for (const [index, plan] of dualPlans.entries()) {
        if (authEpoch !== state.authEpoch) return;
        if (current()) button.textContent = `正在上传 ${index + 1}/2（${plan.label}）…`;
        const query = new URLSearchParams({ name, version, archive_type: plan.archive, note, filename: plan.file.name });
        query.set("managed_miner_type", managedType);
        query.set("managed_os_family", plan.osFamily);
        query.set("managed_channel", "test");
        if (plan.variant != null) query.set("managed_variant", plan.variant);
        try {
          await api(`/api/miner-packages/upload?${query.toString()}`, {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream" },
            body: plan.file,
            timeoutMs: LARGE_UPLOAD_TIMEOUT_MS,
          });
          results.push({ ...plan, ok: true });
        } catch (error) {
          results.push({ ...plan, ok: false, message: error?.message || String(error) });
        }
      }
      if (authEpoch !== state.authEpoch) return;
      const successes = results.filter((item) => item.ok);
      const failures = results.filter((item) => !item.ok);
      if (successes.length) await refreshAll(true);
      if (!current()) return;
      if (!failures.length) {
        $("#minerPackageDialog").close();
        toast(`矿工软件包已上传并登记，已归类到 ${minerPackageTypeLabel(managedType)} 测试版（同版本号 Windows 与 Linux 各一包）`);
      } else if (successes.length) {
        errorElement.textContent = `${successes.map((item) => `${item.label} 包已登记`).join("；")}；${failures.map((item) => `${item.label} 包未登记：${item.message}`).join("；")}。已成功的登记保留有效；修正后可单独重试未登记的平台。`;
      } else {
        errorElement.textContent = `${failures.map((item) => `${item.label} 包未登记：${item.message}`).join("；")}。`;
      }
    } else if (source === "upload") {
      const file = $("#minerPackageFile").files[0];
      const query = new URLSearchParams({ name, version, archive_type: archiveType, note, filename: file.name });
      Object.entries(metadata || {}).forEach(([key, value]) => query.set(key, value));
      await api(`/api/miner-packages/upload?${query.toString()}`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: file,
        timeoutMs: LARGE_UPLOAD_TIMEOUT_MS,
      });
      if (!current()) return;
      $("#minerPackageDialog").close();
      const category = metadata ? `，已归类到 ${minerPackageTypeLabel(metadata.managed_miner_type)} ${metadata.managed_channel === "custom" ? "自定义包" : "测试版"}` : "";
      toast(`矿工软件包已上传并登记${category}`);
      await refreshAll(true);
    } else {
      await api("/api/miner-packages/import", {
        method: "POST",
        body: {
          name,
          version,
          download_url: $("#minerPackageUrl").value.trim(),
          archive_type: archiveType,
          note,
          ...(metadata || {}),
        },
        timeoutMs: LARGE_UPLOAD_TIMEOUT_MS,
      });
      if (!current()) return;
      $("#minerPackageDialog").close();
      const category = metadata ? `，已归类到 ${minerPackageTypeLabel(metadata.managed_miner_type)} ${metadata.managed_channel === "custom" ? "自定义包" : "测试版"}` : "";
      toast("矿工软件包已从 HTTPS 地址导入" + category);
      await refreshAll(true);
    }
  } catch (error) {
    if (current()) errorElement.textContent = error.message;
  } finally {
    if (current()) {
      button.disabled = false;
      button.textContent = originalButtonText;
    }
  }
}

function normalizeWorkerNameTemplate(value) {
  return String(value || "").replace(/%[0-9a-fA-F]{2}|%[A-Za-z_][A-Za-z0-9_]*%|\{(?:hostname|agent_name)\}/g, (token) =>
    /^(?:%(?:worker_name|work_name)%|\{(?:hostname|agent_name)\})$/i.test(token) ? "%WORKER_NAME%" : token);
}

function validateWorkerNameTemplate(value) {
  const result = normalizeWorkerNameTemplate(value).trim();
  if (!result || result.length > 512 || /[\x00-\x1f\x7f]/.test(result)
      || /[{}]/.test(result.replace(/\{(?:system_hostname|agent_id)\}/g, ""))) {
    throw new Error("Worker 模板支持 %WORKER_NAME%、{system_hostname} 和 {agent_id}，最多 512 字符；旧名称别名仍兼容。");
  }
  return result;
}

function walletOptions() {
  return state.wallets.map((wallet) => `<option value="${escapeHtml(wallet.id)}" data-coin="${escapeHtml(wallet.coin)}">${escapeHtml(wallet.coin)} · ${escapeHtml(wallet.name)}</option>`).join("");
}

function setSecondaryEnabled(enabled) {
  const checkbox = $("#flightSecondaryEnabled");
  const fields = $("#flightSecondaryFields");
  checkbox.checked = enabled;
  checkbox.setAttribute("aria-expanded", String(enabled));
  fields.disabled = !enabled;
  fields.classList.toggle("hidden", !enabled);
  const count = $("#flightEditorJobCount");
  if (count) count.textContent = enabled ? "2 个挖矿任务" : "1 个挖矿任务";
  if (!enabled && state.flightMinerConfigPrefix === "flightSecondary") closeFlightMinerConfig({ restoreFocus: false });
}

function flightMinerConfigIsOpen() {
  return Boolean(state.flightMinerConfigPrefix && $("#flightForm")?.classList.contains("flight-miner-config-open"));
}


function closeFlightMinerConfig({ restoreFocus = true } = {}) {
  const form = $("#flightForm");
  const prefix = state.flightMinerConfigPrefix;
  if (prefix === "flightSecondary") $("#flightPrimaryFields .flight-editor-job-header")?.after($("#flightWorkerField"));
  form?.classList.remove("flight-miner-config-open");
  $$(".flight-editor-job.is-config-target", form).forEach((field) => field.classList.remove("is-config-target"));
  if (form) form.scrollTop = prefix ? state.flightEditorReturnTop : 0;
  state.flightMinerConfigPrefix = null;
  state.flightEditorReturnTop = 0;
  if (restoreFocus && prefix && $("#flightDialog")?.open) {
    form?.querySelector(`[data-flight-configure="${prefix}"]`)?.focus({ preventScroll: true });
  }
}

function openFlightMinerConfig(prefix) {
  const form = $("#flightForm");
  const fieldset = prefix === "flightSecondary" ? $("#flightSecondaryFields") : $("#flightPrimaryFields");
  if (!form || !fieldset || fieldset.disabled || state.flightHistoricalReadOnly) return;
  if (state.flightMinerConfigPrefix === prefix) return;
  if (state.flightMinerConfigPrefix) closeFlightMinerConfig({ restoreFocus: false });
  state.flightEditorReturnTop = form.scrollTop;
  state.flightMinerConfigPrefix = prefix;
  // Both jobs use one template. Move that input, not a second copy of its value.
  if (prefix === "flightSecondary") $("#flightSecondaryFields .flight-editor-job-header")?.after($("#flightWorkerField"));
  fieldset.classList.add("is-config-target");
  form.classList.add("flight-miner-config-open");
  const details = $(prefix === "flightSecondary" ? "#flightSecondaryAdvanced" : "#flightAdvanced");
  if (details) details.open = true;
  form.scrollTop = 0;
  const input = $(`#${prefix}ExtraArgs`);
  const reset = fieldset.querySelector("[data-flight-config-reset]");
  if (reset) reset.hidden = Boolean(input?.disabled);
  const firstControl = fieldset.querySelector(
    ".flight-miner-config-only:not(.hidden) :is(input, select, textarea, button):not(:disabled)",
  );
  firstControl?.focus({ preventScroll: true });
}

function reportFlightInvalidControl(control) {
  if (!control) return;
  const fieldset = control.closest("[data-flight-config-fieldset]");
  if (fieldset && control.closest(".flight-miner-config-only")) {
    openFlightMinerConfig(fieldset.dataset.flightConfigFieldset);
  }
  requestAnimationFrame(() => {
    control.reportValidity();
    control.focus({ preventScroll: true });
    control.scrollIntoView({ block: "center", inline: "nearest" });
  });
}

function validateFlightFormForSave(form) {
  if (form.checkValidity()) return true;
  reportFlightInvalidControl(form.querySelector("input:invalid,select:invalid,textarea:invalid"));
  return false;
}

function validateActiveFlightMinerConfig(form) {
  const invalid = form.querySelector(
    ".is-config-target .flight-miner-config-only:invalid, "
    + ".is-config-target .flight-miner-config-only :invalid",
  );
  if (!invalid) return true;
  reportFlightInvalidControl(invalid);
  return false;
}

function resetActiveFlightMinerConfig() {
  const prefix = state.flightMinerConfigPrefix;
  if (!prefix) return;
  const elements = managedLegElements(prefix);
  if (elements.extraArgs.disabled) return;
  const preset = $(`#${prefix}ScriptInfo`).dataset.preset || "";
  flightCliDrafts.delete(elements.extraArgs);
  syncFlightCli(prefix, preset);
  renderManagedVersionCompatibility(prefix);
  elements.extraArgs.focus();
  toast("已恢复默认命令行参数，其他设置保持不变");
}

// Keep the audited built-in miner experience available before authentication,
// during a controller upgrade, and whenever the adapter catalog request fails.
// A catalog response refreshes metadata for identities in this build's trusted
// registry; remote-only identities remain unsupported until a controller update.
// Generated from the same trusted registry as /api/miner-adapters.
const fallbackMinerAdapters = (() => {
  try {
    const data = typeof document !== "undefined" ? document.querySelector("#minerAdapterBootstrap")?.textContent : "";
    const parsed = JSON.parse(data || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
})();

const legacyMinerAdapterOrder = new Map([
  ["xmrig", 0], ["srbminer", 1], ["pearlminer", 2],
]);

const algorithmDisplayNames = Object.freeze({
  dynex: "Dynex",
  xelishashv3: "XelisHashV3",
  cryptix_ox8: "Cryptix OX8",
  zil: "ZIL",
  quantus: "Quantus",
  randomx: "RandomX",
  pearlhash: "PearlHash",
  etchash: "Etchash",
  ethash: "Ethash",
  kawpow: "KawPow",
  autolykos2: "Autolykos2",
  fishhash: "FishHash",
  qhash: "QHash",
  cryptix: "Cryptix",
  btx: "BTX",
  xelis: "Xelis",
  heavyhash: "HeavyHash",
  blake3_decred: "BLAKE3 Decred",
  karlsenhashv2: "KarlsenHashV2",
  walahash: "WalaHash",
  xhash: "XHash",
  aleph: "ALEPH",
  "beam-iii": "BEAM-III",
  c29ae: "C29AE",
  c30ctx: "C30CTX",
  c31: "C31",
  c32: "C32",
  cr29: "CR29",
  equi144_5: "EQUI144_5",
  equi144_5_excc: "EQUI144_5_EXCC",
  equi192_7: "EQUI192_7",
  equi210_9: "EQUI210_9",
  ethashb3: "ETHASHB3",
  flux: "FLUX",
  gram: "GRAM",
  karlsenv2: "KARLSENV2",
  nexa: "NEXA",
  octopus: "OCTOPUS",
  pyrin: "PYRIN",
  pyrinv2: "PYRINV2",
  radiant: "RADIANT",
  sha3x: "SHA3X",
  ubqhash: "UBQHASH",
});

function availableMinerAdapters() {
  const retiredIdentities = new Set(Object.keys(RETIRED_MINER_LABELS));
  const available = (item) => item && typeof item === "object" && String(item.miner_type || "").trim()
    && ![item.miner_type, item.adapter_id].some((identity) => retiredIdentities.has(String(identity || "").trim().toLowerCase()));
  const fallback = fallbackMinerAdapters.filter(available);
  const fallbackTypes = new Set(fallback.map((item) => String(item.miner_type).trim().toLowerCase()));
  const remote = Array.isArray(state.minerAdapters) ? state.minerAdapters.filter((item) => available(item)
    && fallbackTypes.has(String(item.miner_type).trim().toLowerCase())) : [];
  if (!remote.length) return [...fallback];
  const byType = new Map(remote.map((item) => [String(item.miner_type).trim().toLowerCase(), item]));
  const merged = fallback.map((fallback) => ({
    ...fallback,
    ...(byType.get(String(fallback.miner_type).trim().toLowerCase()) || {}),
    miner_type: fallback.miner_type,
    adapter_id: fallback.adapter_id,
  }));
  return merged.sort((left, right) => {
    const leftType = String(left.miner_type || "").trim().toLowerCase();
    const rightType = String(right.miner_type || "").trim().toLowerCase();
    const leftOrder = legacyMinerAdapterOrder.get(leftType) ?? Number.MAX_SAFE_INTEGER;
    const rightOrder = legacyMinerAdapterOrder.get(rightType) ?? Number.MAX_SAFE_INTEGER;
    return leftOrder - rightOrder || String(left.display_name || leftType).localeCompare(String(right.display_name || rightType), "zh-CN");
  });
}

function minerAdapterDefinition(minerType) {
  const normalized = String(minerType || "").trim().toLowerCase();
  return availableMinerAdapters().find((item) => String(item.miner_type || "").trim().toLowerCase() === normalized) || null;
}

function minerAdapterOptionLabel(adapter) {
  const minerType = String(adapter?.miner_type || "").trim().toLowerCase();
  if (minerType === "xmrig") return "XMRig（XMR / CPU 推荐）";
  if (minerType === "srbminer") return "SRBMiner-MULTI（CPU / GPU）";
  if (minerType === "pearlminer") return "Pearl Miner（PEARL / GPU）";
  const resources = Array.isArray(adapter?.resource_kinds)
    ? adapter.resource_kinds.map((item) => String(item).toUpperCase()).filter(Boolean)
    : [];
  return `${String(adapter?.display_name || minerType || "未知矿工")}${resources.length ? `（${resources.join(" / ")}）` : ""}`;
}

function populateManagedMinerTypeSelect(prefix, selectedType = "") {
  const select = $(`#${prefix}MinerType`);
  if (!select) return;
  const current = String(selectedType || select.value || "").trim().toLowerCase();
  const adapters = availableMinerAdapters();
  select.innerHTML = adapters.map((adapter) => {
    const minerType = String(adapter.miner_type || "").trim().toLowerCase();
    return `<option value="${escapeHtml(minerType)}" data-adapter-id="${escapeHtml(adapter.adapter_id || "")}">${escapeHtml(minerAdapterOptionLabel(adapter))}</option>`;
  }).join("");
  const canChooseScript = prefix === "flight" || ($("#flightMinerType").value.startsWith("imported-")
    && importedByProfile($("#flightMinerType").value)?.launch.preset === "srbminer");
  const imports = canChooseScript && state.minerScripts?.length
    ? importedMinerVersions().filter(item => prefix === "flight" || item.launch.format === "preset") : [];
  const pending = prefix==="flight" && !state.minerScriptsStale ? (state.minerScripts || []).filter(s=>!imports.some(v=>v.script_key===s.key)) : [];
  let restored = "";
  if (imports.length || pending.length) {
    const byScript = new Map();
    for (const item of imports) {
      if (!byScript.has(item.script_key) || item.miner_profile===current) byScript.set(item.script_key,item);
    }
    const waiting=pending.map(script=>`<option value="imported-empty-${escapeHtml(script.key)}">脚本 · ${escapeHtml(script.name)}（暂无版本）</option>`);
    if (current.startsWith("imported-empty-")) restored=byScript.get(current.slice("imported-empty-".length))?.miner_profile || "";
    select.insertAdjacentHTML("beforeend", `<optgroup label="适配脚本">${[...byScript.values()].map((item) =>
      `<option value="${escapeHtml(item.miner_profile)}">脚本 · ${escapeHtml(item.name)}</option>`).join("")}${waiting.join("")}</optgroup>`);
  }
  if (current && !restored && !pending.some(s=>"imported-empty-"+s.key===current)
      && !imports.some((item) => item.miner_profile === current)
      && !adapters.some((item) => String(item.miner_type).trim().toLowerCase() === current)) {
    select.insertAdjacentHTML("beforeend", `<option value="${escapeHtml(current)}" data-history-adapter="true">${current.startsWith("imported-") ? "旧适配已停用" : escapeHtml(RETIRED_MINER_LABELS[current] || current)+" · 已退休 / 历史适配器"}</option>`);
  }
  const preferred = restored || current
    || (prefix === "flightSecondary" && minerAdapterDefinition("pearlminer") ? "pearlminer" : "")
    || (minerAdapterDefinition("xmrig") ? "xmrig" : "")
    || String(adapters[0]?.miner_type || "");
  select.value = preferred;
}

function minerAdapterAlgorithms(minerType) {
  const raw = minerAdapterDefinition(minerType)?.algorithms;
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  return raw.map((item) => {
    const source = item && typeof item === "object" ? item : { name: item };
    const name = String(source.name || "").trim().toLowerCase();
    return { ...source, name };
  }).filter((item) => item.name && !seen.has(item.name) && seen.add(item.name));
}

function minerAdapterDefaultAlgorithm(minerType, coin = "") {
  const adapter = minerAdapterDefinition(minerType);
  if (!adapter) return "";
  const coinDefaults = adapter.coin_defaults && typeof adapter.coin_defaults === "object"
    ? adapter.coin_defaults
    : {};
  return String(coinDefaults[String(coin || "").trim().toUpperCase()] || adapter.default_algorithm || "").trim().toLowerCase();
}

function minerAdapterHasCapability(minerType, capability) {
  const capabilities = minerAdapterDefinition(minerType)?.capabilities;
  return Array.isArray(capabilities) && capabilities.includes(capability);
}

function minerAdapterOptionNames(minerType) {
  const options = minerAdapterDefinition(minerType)?.options;
  return new Set(Array.isArray(options) ? options.map((option) => String(option?.name || "")).filter(Boolean) : []);
}

function minerAdapterAlgorithmSpec(minerType, algorithm) {
  const name = String(algorithm || "").trim().toLowerCase();
  return minerAdapterAlgorithms(minerType).find((item) => item.name === name || (item.aliases || []).includes(name)) || null;
}

function minerAdapterAlgorithmResource(minerType, algorithm, selectedResource = "") {
  const spec = minerAdapterAlgorithmSpec(minerType, algorithm);
  return String(selectedResource || spec?.resource_kind || "").toLowerCase();
}

function algorithmVersionReason(spec, version) {
  if (!spec || !version) return "";
  const parse = (value) => /^\d+\.\d+\.\d+$/.test(String(value || "")) ? String(value).split(".").map(Number) : null;
  const chosen = parse(version);
  if (!chosen) return "";
  const compare = (left, right) => left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
  const minimum = parse(spec.minimum_version), removed = parse(spec.removed_version);
  if (minimum && compare(chosen, minimum) < 0) return `${spec.name} 需要矿工 ${spec.minimum_version} 或更新版本`;
  if (removed && compare(chosen, removed) >= 0) return `${spec.name} 已在矿工 ${spec.removed_version} 移除；历史记录保留，请选择兼容旧版本`;
  return "";
}

function managedLegResource(prefix) {
  const elements = managedLegElements(prefix);
  if (elements.type.value.startsWith("imported-")) return importedByProfile(elements.type.value)?.resource || "";
  return minerAdapterAlgorithmResource(elements.type.value, effectiveFlightAlgorithm(prefix), adapterSchemaOptionValue(prefix, "resource_kind", ""));
}

function managedLegProtocolReason(prefix, { requirePin = true } = {}) {
  const elements = managedLegElements(prefix), type = elements.type.value;
  const algorithm = effectiveFlightAlgorithm(prefix), adapter = minerAdapterDefinition(type);
  const spec = minerAdapterAlgorithmSpec(type, algorithm);
  const versionReason = algorithmVersionReason(spec, elements.version.value);
  if (versionReason) return versionReason;
  const resources = spec?.supported_resources || (spec?.resource_kind ? [spec.resource_kind] : []);
  const resource = managedLegResource(prefix);
  if (resources.length && !resources.includes(resource)) return "所选算法不支持此任务资源";
  const coin = String(elements.coin.value || "").toUpperCase();
  if (spec?.coins?.length && coin && !spec.coins.includes(coin)) return "所选算法与当前钱包币种不兼容";
  const url = $(`#${prefix}Pool`)?.value.trim() || "";
  const scheme = url.match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1]?.toLowerCase();
  if (!scheme) return "";
  if (type.startsWith("imported-")) return scriptPoolReason(importedByProfile(type),url);
  if (adapter?.pool_schemes?.length && !adapter.pool_schemes.includes(scheme)) return "当前矿工不支持此矿池协议";
  const rule = adapter?.protocol_requirements?.[scheme];
  if (!rule) return "";
  if (rule.algorithms?.length && !rule.algorithms.includes(spec?.name || algorithm)) return "此矿池协议不适用于所选算法";
  if (requirePin) for (const name of rule.required_options || []) {
    const value = adapterSchemaOptionValue(prefix, name, "");
    if (typeof value !== "string" || !value.trim()) return "Quantus QUIC 需要节点提供的 DER 证书 SHA256 pin";
  }
  if (requirePin && rule.wallet_mode_option && adapterSchemaOptionValue(prefix, rule.wallet_mode_option, rule.default_wallet_mode) === "token" && !$(`#${prefix}PoolPassword`)?.value.trim()) return "私有节点 QUIC 需要输入节点提供的私密认证 token";
  return "";
}

function syncManagedProtocolUI(prefix) {
  const elements = managedLegElements(prefix), adapter = minerAdapterDefinition(elements.type.value);
  const spec = minerAdapterAlgorithmSpec(elements.type.value, effectiveFlightAlgorithm(prefix));
  const pool = $(`#${prefix}Pool`), scheme = pool?.value.match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1]?.toLowerCase();
  const quic = elements.type.value === "srbminer" && spec?.name === "quantus" && scheme === "quic";
  const nodeToken = quic && adapterSchemaOptionValue(prefix, "quic_wallet_mode", "wallet") === "token";
  const reason = managedLegProtocolReason(prefix);
  if (pool) pool.setCustomValidity(reason);
  const pin = $('[data-adapter-option="tls_cert_sha256"]', adapterOptionContainer(prefix));
  if (pin) {
    pin.required = quic;
    pin.closest("label")?.classList.toggle("hidden", !quic && !pin.value);
  }
  const mode = '[data-adapter-option="quic_wallet_mode"]';
  const modeSelect = $(mode, adapterOptionContainer(prefix));
  modeSelect?.closest("label")?.classList.toggle("hidden", !quic && !modeSelect.value);
  if (modeSelect?.options[0]) modeSelect.options[0].textContent = "公共矿池：付款钱包（默认）";
  const resource = $('[data-adapter-option="resource_kind"]', adapterOptionContainer(prefix));
  if (resource) {
    const allowed = spec?.supported_resources || [spec?.resource_kind].filter(Boolean);
    [...resource.options].forEach((option) => { if (option.value) option.disabled = !allowed.includes(option.value); });
    if (resource.options[0]) resource.options[0].textContent = `算法默认（${String(spec?.resource_kind || "").toUpperCase()}）`;
  }
  if (elements.type.value === "srbminer") {
    $(`#${prefix}PoolLabelText`).textContent = spec?.name === "quantus" ? "Quantus Stratum / QUIC 地址" : "SRBMiner Stratum 矿池地址";
    $(`#${prefix}PoolHint`).textContent = spec?.name === "quantus"
      ? "Quantus 3.6.4+ 可使用 Stratum 或 QUIC 地址。QUIC 需要证书 pin；公共矿池使用付款钱包，私有节点请在矿工配置中明确选择 token 身份。Intel ARC 需要 3.7.0+，AMD RX4xx/RX5xx 需要 3.6.8+。"
      : "保持所选矿工支持的协议与端口；资源按实际任务选择，不同时占用 CPU 和 GPU。";
    const field = $(`#${prefix}PoolPasswordField`);
    if (field?.firstChild?.nodeType === 3) field.firstChild.textContent = nodeToken ? "私有节点 QUIC 认证 token" : "矿池密码";
    const hint = field?.querySelector("small");
    if (hint) hint.textContent = nodeToken ? "输入节点提供的 token；此私密值用于节点认证，付款钱包仍单独保存。" : (quic ? "公共 QUIC 矿池使用所选付款钱包；此密码不作为连接身份。" : "多数 Stratum 矿池使用 x；它不是控制端或系统密码。");
  }
}

function srbDualPairSupported(primary, secondary, primaryResource, secondaryResource) {
  const adapter = minerAdapterDefinition("srbminer");
  if (primary === secondary && primary === "randomx") return false;
  if ((adapter?.dual_any_secondary || []).includes(primary)) return true;
  if ([primaryResource, secondaryResource].includes("cpu") && [primaryResource, secondaryResource].includes("gpu")) return true;
  return (adapter?.dual_algorithm_pairs || []).some((pair) => pair[0] === primary && pair[1] === secondary);
}

function populateManagedAlgorithmSelect(prefix, selectedAlgorithm = "") {
  const elements = managedLegElements(prefix);
  if (!elements.algorithm) return;
  const current = String(selectedAlgorithm || elements.algorithm.value || "").trim().toLowerCase();
  const algorithms = minerAdapterAlgorithms(elements.type.value).filter((item) => !algorithmVersionReason(item, elements.version.value));
  elements.algorithm.innerHTML = '<option value="">自动</option>' + algorithms.map((algorithm) => (
    `<option value="${escapeHtml(algorithm.name)}">${escapeHtml(algorithmDisplayNames[algorithm.name] || algorithm.name)}</option>`
  )).join("");
  if (current && !algorithms.some((algorithm) => algorithm.name === current)) {
    elements.algorithm.insertAdjacentHTML("beforeend", `<option value="${escapeHtml(current)}" data-history-algorithm="true">${escapeHtml(current)} · 历史 / 当前版本不可用</option>`);
  }
  elements.algorithm.value = current;
}

function adapterOptionContainer(prefix) {
  return $(`#${prefix}AdapterOptions`);
}

function adapterSchemaOptionValue(prefix, name, fallback = undefined) {
  const container = adapterOptionContainer(prefix);
  if (!container) return fallback;
  try {
    const stored = JSON.parse(container.dataset.optionValues || "{}");
    return Object.hasOwn(stored, name) ? stored[name] : fallback;
  } catch (_error) {
    return fallback;
  }
}

function resetAdapterSchemaOptionValues(prefix, extra = {}) {
  const container = adapterOptionContainer(prefix);
  if (!container) return;
  container.innerHTML = "";
  container.classList.add("hidden");
  const {resource_kind, quic_wallet_mode, tls_cert_sha256} = extra;
  container.dataset.optionValues = JSON.stringify({resource_kind, quic_wallet_mode, tls_cert_sha256});
}

function preserveRenderedAdapterOptionValues(prefix) {
  const container = adapterOptionContainer(prefix);
  if (!container?.children.length) return;
  container.dataset.optionValues = JSON.stringify(collectAdapterSchemaOptions(prefix));
}

function syncManagedExtraArgsHint(prefix) {
  const hint = $(`#${prefix}CliHint`);
  hint.textContent = usesIntegratedSrbDual()
    ? "同进程双挖。两路的保活可分别设置，进程级参数只填一次。"
    : "只填参数，用空格或换行分隔。";
}

function renderFlightCliHelp(prefix, schema) {
  const {kind, algorithm, fields} = schema;
  const examples = {
    onezerominer: "--stats-interval 30 --hashrate-avg 10",
    xmrig: "--threads 4 --print-time=30",
    srbminer: fields.some(f=>f.name==="cpu_threads") ? "--cpu-threads 4 --extended-log" : "--hashrate-report-interval 30",
    pearlminer: algorithm === "pearlhash" ? "--startup-bench" : "",
  };
  const entries = flightCliGuideFields(schema).map(field => {
    let note = field.title;
    if (field.type === "vector") note += ` · 1–${field.maximum}，星号保留默认，多卡用逗号分隔`;
    else if (field.type === "choice") note += " · " + field.choices.join(" / ");
    else if (field.type === "integer" && field.maximum != null) note += ` · ${field.minimum}–${field.maximum}${field.unit||""}`;
    if (field.name === "huge_pages") note += " · Windows 启用大页可能需要管理员权限和重启";
    if (field.name === "randomx_1gb_pages") note += " · 需 Linux 原生环境已配置大页";
    if (field.name === "cpu_max_threads_hint") note += "%";
    if (field.hint) note += " · "+field.hint;
    return [field.flag,note,field.type === "boolean" ? "true" : "x"];
  });
  const example = examples[kind];
  $(`#${prefix}ExtraArgs`).placeholder = example ? "例如 "+example : "留空使用矿工默认参数";
  const name = minerAdapterDefinition(kind)?.display_name || kind;
  $(`#${prefix}CliMiner`).textContent = schema.script ? algorithm : [name,algorithm].filter(Boolean).join(" · ");
  $(`#${prefix}CliGuide`).innerHTML = entries.map(([flag,note,sample]) =>
    `<button type="button" data-cli-flag="${escapeHtml(flag)}" data-sample="${sample}" aria-controls="${prefix}ExtraArgs">
      <code>${escapeHtml(flag)} <b>${sample}</b></code><span>${escapeHtml(note)}</span>
    </button>`).join("");
  $(`#${prefix}CliHelp`).hidden = !entries.length;
  $(`#${prefix}CliSummary`).textContent = kind === "onezerominer" ? "当前算法支持的参数" : "常用参数";
  syncManagedExtraArgsHint(prefix);
}

function updateFlightCliGuide(prefix, input) {
  const schema = flightCliDrafts.get(input)?.schema;
  if (!schema) return;
  const present = new Map();
  try {
    for (const {field,value} of flightCliMatches(schema,input.value)) {
      if (!present.has(field.flag)) present.set(field.flag,value);
    }
  } catch {
    // An unfinished quote is reported by the regular form validator.
  }
  for (const button of $$("[data-cli-flag]", $(`#${prefix}CliGuide`))) {
    const flag = button.dataset.cliFlag;
    const exists = present.has(flag);
    const value = present.get(flag) || button.dataset.sample;
    const preview = $("b",button);
    if (preview.textContent !== value) preview.textContent = value;
    button.classList.toggle("is-present", exists);
    button.classList.toggle("needs-value", exists && value.toLowerCase()==="x");
    button.title = exists ? "定位并选中已有值" : "添加到命令行";
    button.setAttribute("aria-label", (exists ? "编辑 " : "添加 ")+flag+" "+value+"，"+$("span", button).textContent);
  }
}

function selectFlightCliExample(prefix, flag) {
  const input = $(`#${prefix}ExtraArgs`);
  const schema = flightCliDrafts.get(input)?.schema;
  if (!schema || input.disabled || input.readOnly || state.flightHistoricalReadOnly || state.flightMinerConfigPrefix !== prefix) return;
  try {
    const edit = flightCliEdit(schema,input.value,flag);
    if (edit.insert) {
      if (input.value.length+edit.insert.length-(edit.replaceEnd-edit.offset) > input.maxLength) {
        throw new Error("命令行已达长度上限，请先精简参数。");
      }
      input.setRangeText(edit.insert,edit.offset,edit.replaceEnd,"end");
      onFlightCliInput(prefix);
    }
    input.focus({preventScroll:true});
    input.setSelectionRange(edit.start,edit.end);
    if (edit.end === input.value.length) input.scrollTop = input.scrollHeight;
  } catch (error) {
    input.focus({preventScroll:true});
    toast(error.message);
  }
  input.scrollIntoView({block:"nearest"});
}

function onFlightCliInput(prefix) {
  validateFlightCli(prefix);
  if ($("#flightMinerType").value.startsWith("imported-")) {
    renderManagedVersionCompatibility("flight");
    if ($("#flightSecondaryEnabled").checked) renderManagedVersionCompatibility("flightSecondary");
  }
}

function validateFlightCli(prefix) {
  const elements = managedLegElements(prefix);
  const input = elements.extraArgs;
  const feedback = $(`#${prefix}CliFeedback`);
  let message = "";
  try {
    if (!input.disabled && flightCliDrafts.get(input)?.schema) {
      const script = elements.type.value.startsWith("imported-") ? importedByProfile(elements.type.value) : null;
      const options = readPresetOptions(elements, script?.launch?.preset);
      if (script?.script_key === "onezerominer") checkOneZeroOptions(script.algorithm, options);
      else if (script?.launch?.format === "preset") validatePresetOptions(script, options);
    }
  } catch (error) {
    message = error.message;
  }
  input.setCustomValidity(message);
  input.setAttribute("aria-invalid",String(Boolean(message)));
  updateFlightCliGuide(prefix,input);
  feedback.textContent = message;
  feedback.hidden = !message;
  return !message;
}

function syncFlightCli(prefix, preset = "") {
  const elements = managedLegElements(prefix);
  const input = elements.extraArgs;
  const kind = preset || elements.type.value;
  const cpu = preset ? kind === "xmrig" || (kind === "srbminer" && elements.type.dataset.scriptResource === "cpu")
    : managedLegUsesCpuRandomX(prefix);
  const algorithm = preset ? elements.algorithm.value : effectiveFlightAlgorithm(prefix);
  const schema = flightCliSchema(kind, algorithm, cpu, Boolean(preset));
  const draft = flightCliDrafts.get(input);
  const key = JSON.stringify(schema);
  if (draft?.key !== key) {
    const sameMiner = draft?.schema?.kind === kind && draft.schema.script === Boolean(preset);
    let seed = draft?.seed || {};
    let invalid = false;
    if (sameMiner) {
      try { seed = readFlightCli(elements); }
      catch { invalid = true; } // Never erase an unfinished edit during a refresh.
    }
    const next = formatFlightCli(schema, seed, Boolean(draft?.editing || sameMiner));
    flightCliDrafts.set(input,{...next, key, schema});
    if (!invalid) input.value = next.rendered;
    $(`#${prefix}CliHelp`).open = false;
  }
  renderFlightCliHelp(prefix,schema);
  validateFlightCli(prefix);
}

// Runtime selection and QUIC authentication remain separate. Secrets and
// resource choices are never emitted into the command-line text.
function renderAdapterOptionControls(prefix) {
  const container = adapterOptionContainer(prefix);
  preserveRenderedAdapterOptionValues(prefix);
  const adapter = minerAdapterDefinition(managedLegElements(prefix).type.value);
  const connection = new Set(["resource_kind","quic_wallet_mode","tls_cert_sha256"]);
  const options = (adapter?.options || []).filter(option => (option.scope || "job") === "job" && connection.has(option.name));
  container.innerHTML = options.map(option => {
    const name = option.name, value = adapterSchemaOptionValue(prefix,name,"");
    const label = {resource_kind:"运行资源", quic_wallet_mode:"QUIC 身份", tls_cert_sha256:"QUIC 证书指纹（SHA-256）"}[name];
    if (option.type === "choice") {
      const choices = option.choices.map(choice =>
        `<option value="${escapeHtml(choice)}"${choice===value?" selected":""}>${escapeHtml(({token:"私有节点认证",wallet:"付款钱包"})[choice] || choice.toUpperCase())}</option>`
      ).join("");
      return `<label>${label}<select data-adapter-option="${name}" data-option-type="choice"><option value="">自动</option>${choices}</select></label>`;
    }
    return `<label>${label}<input type="text" maxlength="${option.max_length}" spellcheck="false" value="${escapeHtml(value)}" data-adapter-option="${name}" data-option-type="string"></label>`;
  }).join("");
  container.classList.toggle("hidden", !container.children.length);
}

function collectAdapterSchemaOptions(prefix) {
  const result = {};
  for (const input of $$("[data-adapter-option]", adapterOptionContainer(prefix))) {
    if (input.value) result[input.dataset.adapterOption] = input.value;
  }
  return result;
}

function flightSecondaryMode() {
  return $("#flightSecondaryMode")?.value === "integrated" ? "integrated" : "independent";
}

function usesIntegratedSrbDual() {
  return $("#flightSecondaryEnabled").checked && flightSecondaryMode() === "integrated";
}

function syncFlightCoin(prefix) {
  // A miner or script may select a compatible wallet without a DOM change event.
  const selected = $(`#${prefix}Wallet`).selectedOptions[0];
  $(`#${prefix}Coin`).value = selected?.dataset.coin || "";
  populateSavedPoolSelectors(prefix);
}

function managedLegElements(prefix) {
  return {
    prefix,
    type: $(`#${prefix}MinerType`),
    version: $(`#${prefix}MinerVersion`),
    wallet: $(`#${prefix}Wallet`),
    coin: $(`#${prefix}Coin`),
    algorithm: $(`#${prefix}Algorithm`),
    devices: $(`#${prefix}DeviceIndices`),
    executionMode: $(`#${prefix}ExecutionMode`),
    gpuBackend: prefix === "flight" ? $("#flightGpuBackend") : $("#flightSecondaryGpuBackend"),
    cudaVariant: prefix === "flight" ? $("#flightCudaVariant") : $("#flightSecondaryCudaVariant"),
    extraArgs: $(`#${prefix}ExtraArgs`),
  };
}

function effectiveFlightAlgorithm(prefix) {
  const elements = managedLegElements(prefix);
  const coin = elements.coin.value.toUpperCase();
  return String(
    elements.algorithm.value
    || minerAdapterDefaultAlgorithm(elements.type.value, coin)
    || "",
  ).toLowerCase();
}

function managedLegUsesCpuRandomX(prefix) {
  const type = managedLegElements(prefix).type.value;
  // Imported options are projected from the verified preset, never a generic CPU flag.
  return !type.startsWith("imported-") && (type === "xmrig" || managedLegResource(prefix) === "cpu");
}

function syncNativeMinerFields(prefix) {
  renderAdapterOptionControls(prefix);
  syncFlightCli(prefix);
}

function managedLegSupportsWsl(prefix) {
  const elements = managedLegElements(prefix);
  if (!elements.executionMode || usesIntegratedSrbDual()
      || (prefix === "flightSecondary" && $("#flightMinerType").value.startsWith("imported-"))) return false;
  return minerAdapterHasCapability(elements.type.value, "wsl_gpu")
    && managedLegResource(prefix) === "gpu";
}

function syncManagedExecutionMode(prefix) {
  const elements = managedLegElements(prefix);
  const field = $(`#${prefix}ExecutionModeField`);
  const hint = $(`#${prefix}ExecutionModeHint`);
  if (!elements.executionMode || !field) return;
  const supported = managedLegSupportsWsl(prefix);
  if (!supported) elements.executionMode.value = "native";
  elements.executionMode.disabled = !supported;
  field.classList.remove("hidden");
  const usesWsl = supported && elements.executionMode.value === "wsl";
  if (usesWsl && elements.type.value === "pearlminer" && elements.gpuBackend) {
    elements.gpuBackend.value = "nvidia";
  }
  if (hint) {
    hint.textContent = usesWsl
      ? "将选择 Linux NVIDIA 矿工包并在 Windows WSL2 中运行；目标机没有 WSL、没有 NVIDIA WSL 映射或当前不可用时，下发会明确报错。"
      : "默认直接在设备系统运行；只有 Windows NVIDIA GPU 矿工可以显式改用 WSL2。";
  }
}

function flightGpuOcIsSupported() {
  if ($("#flightMinerType").value !== "srbminer" || $("#flightExecutionMode")?.value === "wsl") return false;
  const primary = managedLegResource("flight");
  if ($("#flightSecondaryEnabled").checked && flightSecondaryMode() === "independent") {
    return primary === "gpu" && managedLegResource("flightSecondary") === "cpu";
  }
  return primary === "gpu" || (usesIntegratedSrbDual() && managedLegResource("flightSecondary") === "gpu");
}

function updateFlightGpuOcIndexHints() {
  $$('[data-flight-gpu-index-hint]', $("#flightGpuOcRows")).forEach((element) => {
    const row = element.closest(".flight-gpu-oc-row");
    element.textContent = row?.dataset.legacyGpuIndex !== undefined
      ? `旧配置：SRBMiner GPU ${row.dataset.legacyGpuIndex}；填写型号即可升级`
      : "例如 5080、5070、5060 Ti；同型号多张卡自动共用本行参数";
  });
}

function syncFlightGpuOcVisibility() {
  const supported = flightGpuOcIsSupported();
  const section = $("#flightGpuOcSection");
  section.classList.toggle("hidden", !supported);
  $$("input, select, textarea, button", section).forEach((control) => {
    control.disabled = !supported;
  });
  updateFlightGpuOcIndexHints();
}

function populateManagedVersionSelect(prefix, selectedVersion = "", resetVersion = false) {
  const elements = managedLegElements(prefix);
  const definition = managedMinerDefinition(elements.type.value);
  const versions = managedMinerVersions(definition);
  const current = resetVersion ? "" : String(selectedVersion || elements.version.value || "");
  const latest = String(definition?.latest_version || definition?.version || versions[0]?.version || "");
  const selected = current || latest || versions[0]?.version || "";
  elements.version.innerHTML = versions.map((version) => (
    `<option value="${escapeHtml(version.version)}">${escapeHtml(managedVersionOptionLabel(version, elements.type.value))}</option>`
  )).join("");
  const found = versions.some((version) => version.version === selected);
  if (selected && !found) {
    elements.version.insertAdjacentHTML(
      "afterbegin",
      `<option value="${escapeHtml(selected)}">${escapeHtml(selected)} · 历史固定版本（目录外）</option>`,
    );
  }
  if (!elements.version.options.length) {
    elements.version.innerHTML = '<option value="">暂无可下发版本</option>';
  }
  elements.version.value = selected;
  elements.version.dataset.catalogMissing = String(Boolean(selected && !found));
  renderManagedVersionCompatibility(prefix);
}

function syncSecondaryMinerVersion() {
  if (!usesIntegratedSrbDual()) {
    $("#flightSecondaryMinerVersion").disabled = false;
    return;
  }
  const primary = $("#flightMinerVersion").value;
  const primaryType = $("#flightMinerType").value;
  if (primaryType.startsWith("imported-")) {
    syncSecondaryMode({ preserveAlgorithm: true });
    return;
  }
  if (!primary || !minerAdapterHasCapability(primaryType, "integrated_dual") || $("#flightSecondaryMinerType").value !== primaryType) return;
  populateManagedVersionSelect("flightSecondary", primary, false);
  $("#flightSecondaryMinerVersion").value = primary;
  $("#flightSecondaryMinerVersion").disabled = true;
}

// A script may select GPUs only when two independent SRBMiner GPU jobs
// need a partition. Keep the original controls so the modal and validation
// always read the same indices; clear them as soon as the partition ends.
function syncScriptGpuSplit() {
  const primary = $("#flightMinerType");
  const primaryScript = primary.value.startsWith("imported-");
  const secondary = $("#flightSecondaryMinerType");
  const independent = primaryScript && $("#flightSecondaryEnabled").checked && flightSecondaryMode() === "independent";
  const gpuPair = independent && managedLegResource("flight") === "gpu" && managedLegResource("flightSecondary") === "gpu";
  const canSplit = gpuPair && (secondary.value === "srbminer" || importedByProfile(secondary.value)?.launch.preset === "srbminer");
  for (const prefix of ["flight","flightSecondary"]) {
    const indices = $(`#${prefix}DeviceIndices`);
    const field = indices.closest("label");
    if (!field) continue;
    if (canSplit) {
      field.firstChild.textContent = "GPU 索引（必填）";
      field.classList.add("flight-job-core-only","script-split-field");
      $(`#${prefix}MinerVersionCompatibility`).after(field);
      $(`#${prefix}DeviceIndicesHint`).textContent = "两个进程分别指定显卡，GPU 索引不能重叠。";
      indices.disabled = false;
      indices.required = true;
    } else {
      if (field.classList.contains("script-split-field")) {
        field.classList.remove("flight-job-core-only","script-split-field");
        field.firstChild.textContent = "GPU 索引（可选）";
        $(`#${prefix}Advanced .inline-grid`).append(field);
        indices.value = "";
        indices.required = false;
      }
      if (primaryScript) {
        indices.value = "";
        indices.disabled = true;
        $(`#${prefix}DeviceIndicesHint`).textContent = "只有两个独立 GPU 任务需要指定显卡。";
      }
    }
  }
  if (independent) $("#flightSecondaryModeHint").textContent = gpuPair
    ? (canSplit ? "两个独立 GPU 进程，分别指定显卡。" : "主挖已使用 GPU。请选择 CPU 矿工，或使用可分配显卡的 SRBMiner。")
    : "启动两个独立进程。第二矿工可单独选择软件、版本和参数。";
}

function resetScriptSecondary() {
  const fields = managedLegElements("flightSecondary");
  const primary = importedByProfile($("#flightMinerType").value);
  const mode = $("#flightSecondaryMode");
  mode.value = primary?.launch.preset === "srbminer" && integratedScriptChoices(primary).length
    ? "integrated" : "independent";
  const fallback = primary?.resource === "gpu" ? "xmrig" : "pearlminer";
  // A disabled choice from the previous primary may become available again.
  for (const option of mode.options) option.disabled = false;
  populateManagedMinerTypeSelect("flightSecondary", fallback);
  setManagedExtra("flightSecondary");
  fields.algorithm.setCustomValidity("");
  fields.wallet.setCustomValidity("");
  $("#flightSecondarySavedPool").value = "";
  $("#flightSecondaryPool").value = "";
  $("#flightSecondaryPoolPassword").value = "x";
  delete $("#flightSecondaryPoolPassword").dataset.dirty;
  syncScriptGpuSplit();
}

function syncScriptSecondary(primary, {preserveAlgorithm, selectedVersion, resetVersion}) {
  const mode = $("#flightSecondaryMode");
  const option = [...mode.options].find(row => row.value === "integrated");
  const choices = integratedScriptChoices(primary);
  const fields = managedLegElements("flightSecondary");
  const integrated = mode.value === "integrated";
  option.disabled = !choices.length && !integrated;
  option.textContent = "SRBMiner 同进程双挖";
  const hint = $("#flightSecondaryModeHint");
  const current = fields.type.value;
  if (integrated) {
    const target = choices.find(row => preserveAlgorithm && row.algorithm === fields.algorithm.value)
      || choices.find(row => state.wallets.some(w => row.coins.includes(w.coin?.toUpperCase())))
      || choices[0];
    hint.textContent = choices.length
      ? "共用主挖程序、版本与来源。第二路只列出当前版本支持的组合。"
      : "当前版本没有可用组合，请更换主挖算法或选择独立模式。";
    const profile = target?.miner_profile || primary.miner_profile;
    if (!selectedVersion && importedByProfile(current)?.script_key !== primary.script_key) {
      preserveAlgorithm = false;
      setManagedExtra("flightSecondary");
      $("#flightSecondaryPool").value = "";
      $("#flightSecondaryPoolPassword").value = "x";
      $("#flightSecondarySavedPool").value = "";
      delete $("#flightSecondaryPoolPassword").dataset.dirty;
    }
    populateManagedMinerTypeSelect("flightSecondary", profile);
  } else {
    populateManagedMinerTypeSelect("flightSecondary", current);
  }
  fields.type.disabled = integrated;
  syncManagedLeg("flightSecondary", {preserveAlgorithm, selectedVersion, resetVersion});
  if (integrated) {
    fields.version.disabled = true;
    $("#flightSecondaryMinerVersionHint").textContent = "跟随主挖的 SRBMiner 版本";
  } else if (!fields.type.value.startsWith("imported-")) {
    fields.version.disabled = false;
    $("#flightSecondaryMinerVersionHint").textContent = "第二矿工独立选版。";
  }
  syncManagedExecutionMode("flight");
  syncManagedExtraArgsHint("flight");
  syncManagedExtraArgsHint("flightSecondary");
  syncScriptGpuSplit();
  renderManagedVersionCompatibility("flight");
}

function syncSecondaryMode({ preserveAlgorithm = false, selectedVersion = "", resetVersion = false } = {}) {
  const script = $("#flightMinerType").value.startsWith("imported-")
    ? importedByProfile($("#flightMinerType").value) : null;
  if (script?.launch.preset === "srbminer" && $("#flightSecondaryEnabled").checked) {
    syncScriptSecondary(script,{ preserveAlgorithm, selectedVersion, resetVersion });
    return;
  }
  if (script) syncScriptGpuSplit();
  if (!script) $("#flightSecondaryHint").textContent = "可使用受支持矿工的同进程双挖，或启动第二个独立托管矿工进程。";
  if (!$("#flightSecondaryEnabled").checked) {
    syncManagedExecutionMode("flight");
    renderManagedVersionCompatibility("flight");
    syncManagedExtraArgsHint("flight");
    syncManagedExtraArgsHint("flightSecondary");
    syncFlightGpuOcVisibility();
    return;
  }
  const mode = $("#flightSecondaryMode");
  const integratedOption = [...mode.options].find((option) => option.value === "integrated");
  const primaryType = $("#flightMinerType").value;
  const primaryAdapter = minerAdapterDefinition(primaryType);
  const primaryName = String(primaryAdapter?.display_name || primaryType);
  const supportsIntegrated = minerAdapterHasCapability(primaryType, "integrated_dual");
  if (integratedOption) {
    integratedOption.disabled = !supportsIntegrated;
    integratedOption.textContent = supportsIntegrated ? `${primaryName} 内置双挖（同一进程）` : "内置双挖（当前矿工不支持）";
  }
  if (!supportsIntegrated && mode.value === "integrated") mode.value = "independent";
  const integrated = usesIntegratedSrbDual();
  syncManagedExecutionMode("flight");
  renderManagedVersionCompatibility("flight");
  $("#flightSecondaryModeHint").textContent = integrated
    ? `同一 ${primaryName} 进程运行两个算法；第二矿工软件和版本自动跟随主挖。`
    : "启动第二个独立托管进程；矿工软件、版本、钱包和矿池互不绑定。";
  $("#flightSecondaryMinerVersionHint").textContent = integrated
    ? `同一 ${primaryName} 进程只能使用一个版本，第二矿工自动跟随主挖。`
    : "独立模式固定自己的版本，不跟随主矿工变更。";
  if (integrated) {
    if (!minerAdapterDefinition($("#flightSecondaryMinerType").value)) {
      // A retired second leg must retain its own identity and fixed version
      // until the operator explicitly chooses a current miner for the copy.
      syncManagedLeg("flightSecondary", { preserveAlgorithm, selectedVersion, resetVersion });
      $("#flightSecondaryMinerType").disabled = false;
      $("#flightSecondaryMinerVersion").disabled = false;
      $("#flightSecondaryModeHint").textContent = "第二矿工已退休或当前不可用；创建副本时请明确选择当前矿工，并核对独立 / 内置双挖模式。";
      return;
    }
    if ($("#flightSecondaryMinerType").value !== primaryType) setManagedExtra("flightSecondary");
    $("#flightSecondaryMinerType").value = primaryType;
    selectedVersion = $("#flightMinerVersion").value || selectedVersion;
    resetVersion = false;
  }
  $("#flightSecondaryMinerType").disabled = integrated;
  syncManagedLeg("flightSecondary", { preserveAlgorithm, selectedVersion, resetVersion });
  $("#flightSecondaryMinerType").disabled = integrated;
  $("#flightSecondaryMinerVersion").disabled = integrated;
  syncManagedExtraArgsHint("flight");
  syncManagedExtraArgsHint("flightSecondary");
  syncFlightGpuOcVisibility();
}

function previewPresetOptions(elements, adapter) {
  try {
    return readPresetOptions(elements, adapter.launch.preset);
  } catch {
    // Incomplete input is reported at the textarea. Do not interrupt typing
    // or a second leg that is still being populated.
    return {};
  }
}

function renderManagedVersionCompatibility(prefix) {
  const elements = managedLegElements(prefix);
  const output = $(`#${prefix}MinerVersionCompatibility`);
  if (!output) return;
  const badge=$("#"+prefix+"VersionChannel");
  const mark = label => {
    if (!badge) return;
    badge.textContent=label;
    badge.hidden=!label;
    badge.dataset.channel=label==="官方"?"official":"test";
  };
  output.classList.toggle("script-compat",elements.type.value.startsWith("imported-"));
  if (elements.type.value.startsWith("imported-")) {
    const adapter = importedByProfile(elements.type.value);
    const preset = adapter?.launch.format === "preset";
    const stale = adapter && elements.type.dataset.scriptSha!==adapter.script_sha256;
    mark(!stale && adapter ? adapter.label : "");
    const hint=$(`#${prefix}PackageHint`);
    if (adapter && hint && !stale) {
      const script=state.minerScripts?.find(row=>row.key===adapter.script_key);
      const source=adapter.origin==="github" ? (adapter.cached ? "GitHub · 原包已缓存" : "GitHub · 保存时下载并校验原包") : "已上传的原包";
      hint.textContent=[source,catalogStatus(script)].filter(Boolean).join(" · ");
    }
    if (stale) {
      output.classList.add("warning");
      output.textContent = "适配脚本已更新，请重新打开飞行表核对参数。";
      return;
    }
    const options = preset || adapter?.script_key === "onezerominer" ? previewPresetOptions(elements, adapter) : {};
    const custom = Object.keys(options).length > 0;
    const compatible = custom ? Object.keys(adapter.platforms).filter(os => presetMatchesPlatform(adapter, os, options)) : [];
    const platforms = custom ? compatible.map(os => os === "windows" ? "Windows" : "Linux").join(" / ") : importedPlatforms(adapter);
    if (adapter && !elements.algorithm.value) {
      output.classList.add("warning");
      output.textContent="当前版本不支持原算法，请重新选择后核对钱包与矿池。";
      return;
    }
    const dual = $("#flightSecondaryEnabled").checked;
    const peer = dual && (prefix === "flight" ? "flightSecondary" : "flight");
    const other = peer && managedLegElements(peer);
    const otherAdapter = peer && importedByProfile(other.type.value);
    const secondary = peer ? {
      miner_type: otherAdapter ? "imported" : other.type.value, miner_profile: other.type.value,
      miner_version: otherAdapter?.release || other.version.value,
      extra_config: otherAdapter ? previewPresetOptions(other, otherAdapter) : {gpu_backend:other.gpuBackend.value}
    } : null;
    const mode = dual ? (usesIntegratedSrbDual() ? "同进程双挖" : "独立双挖") : "原生单挖";
    const peers = secondary ? scriptSecondaryPlatforms(secondary) : null;
    const common = peers && adapter ? importedPlatforms({platforms:Object.fromEntries(
      peers.filter(os=>adapter.platforms[os] && (!custom || compatible.includes(os))).map(os=>[os,true]))}) : platforms;
    const required = dual ? "0.9.8" : adapter?.requires_v2 ? "0.9.7" : "0.9.6";
    const requirement = adapter?.script_key === "onezerominer"
      ? custom ? "需 Agent 支持 OneZeroMiner 自定义参数" : "需 Agent 上报 OneZeroMiner 脚本能力"
      : `Agent ${required}+${dual ? "" : " · 需适配脚本能力"}`;
    output.classList.toggle("warning", !adapter || !platforms || common === "平台包缺失");
    output.innerHTML = adapter ? `<strong>${escapeHtml(common || "无匹配平台")}</strong>
      <span>${mode} · ${requirement}</span>
      <span>${escapeHtml(importedAvailability(adapter, options, secondary))}</span>`
      : "<strong>当前没有可用的适配版本。请刷新 GitHub 目录，或在软件库中核对原包绑定。</strong>";
    return;
  }
  const entry = managedVersionEntry(elements.type.value, elements.version.value);
  mark(managedChannel(entry));
  if (!entry) {
    output.classList.add("warning");
    output.innerHTML = `<strong>版本 ${escapeHtml(elements.version.value || "未知")} 当前在控制端版本目录中不可用</strong><span>编辑时可原样保留；重新下载或下发前请改选当前可用版本。</span>`;
    return;
  }
  const testGroup = ["windows", "linux", "linux-nvidia", "linux-amd"]
    .some((platform) => String(managedVersionAsset(entry, platform)?.package_id || "").startsWith("test-"));
  output.classList.remove("warning");
  const usesWsl = elements.executionMode?.value === "wsl";
  const platforms = usesWsl
    ? [[elements.type.value === "pearlminer" ? "linux-nvidia" : "linux", "WSL · Linux NVIDIA"]]
    : (elements.type.value === "pearlminer"
      ? [["windows", "Windows"], ["linux-nvidia", "Linux NVIDIA"], ["linux-amd", "Linux AMD"]]
      : [["windows", "Windows"], ["linux", "Linux"]]);
  const platformMarkup = platforms.map(([platform, label]) => {
    const asset = platform === "linux-nvidia"
      ? (managedVersionAsset(entry, "linux-nvidia") || managedVersionAsset(entry, "linux"))
      : managedVersionAsset(entry, platform);
    const filename = managedAssetFilename(asset);
    const uploadedBuild = String(asset?.package_id || "").startsWith("test-");
    const available = !!asset && asset.available !== false && (uploadedBuild || !testGroup);
    const description = !available ? "此版本无对应安装包"
      : uploadedBuild ? `${filename || "上传构建"} · 上传构建（非官方）`
      : filename || "可用，文件名由控制端管理";
    return `<span class="platform-asset ${available ? "available" : "unavailable"}"><strong>${label}</strong><code>${escapeHtml(description)}</code></span>`;
  }).join("");
  output.innerHTML = (testGroup
    ? "<strong>同一上传构建版本按目标设备系统分发软件包；缺少对应平台时明确失败，不会自动改用官方包。WSL 使用 Linux 包。</strong>"
    : "") + platformMarkup;
}

function pearlMinerPoolUrlSupported(value) {
  return /^(?:pearl|stratum\+(?:tcp|ssl)):\/\//i.test(String(value || "").trim());
}

function syncManagedLeg(prefix, { preserveAlgorithm = false, selectedVersion = "", resetVersion = false } = {}) {
  const elements = managedLegElements(prefix);
  const minerType = elements.type.value;
  if (elements.type.dataset) elements.type.dataset.currentProfile = minerType;
  if (minerType.startsWith("imported-") || elements.type.dataset?.imported) {
    if (syncImportedLeg(elements, selectedVersion, resetVersion, preserveAlgorithm)) {
      if (prefix === "flightSecondary" || !selectedVersion) syncScriptGpuSplit();
      return;
    }
  }
  const isXmrig = minerType === "xmrig";
  const isPearl = minerType === "pearlminer";
  const hasAdapter = Boolean(minerAdapterDefinition(minerType));
  $(`#${prefix}ExtraArgsField`)?.classList.toggle("hidden", !hasAdapter);
  if (elements.extraArgs) elements.extraArgs.disabled = !hasAdapter;
  const adapterAlgorithms = minerAdapterAlgorithms(minerType);
  if (prefix === "flightSecondary" && hasAdapter && usesIntegratedSrbDual()) {
    selectedVersion = $("#flightMinerVersion").value || selectedVersion;
    resetVersion = false;
  }
  populateManagedVersionSelect(prefix, selectedVersion, resetVersion);
  const requiredCoin = isXmrig ? "XMR" : (isPearl ? "PEARL" : "");
  const requiredCoins = requiredCoin ? [requiredCoin] : [];
  if (requiredCoins.length && !requiredCoins.includes(elements.wallet.selectedOptions[0]?.dataset.coin?.toUpperCase())) {
    const matchingOption = [...elements.wallet.options].find((option) => requiredCoins.includes(option.dataset.coin?.toUpperCase()));
    if (matchingOption) elements.wallet.value = matchingOption.value;
  }
  syncFlightCoin(prefix);
  const coin = elements.coin.value.toUpperCase();
  populateManagedAlgorithmSelect(prefix, preserveAlgorithm ? elements.algorithm.value : "");
  const walletError = isXmrig && coin !== "XMR"
    ? "XMRig 简单模式需要先添加并选择 XMR 钱包"
    : (isPearl && coin !== "PEARL" ? "Pearl Miner 需要先添加并选择 PEARL 钱包" : "");
  elements.wallet.setCustomValidity(walletError);
  elements.algorithm.disabled = adapterAlgorithms.length <= 1;
  elements.devices.disabled = !minerAdapterHasCapability(minerType, "device_selection");
  const deviceHint = $(`#${prefix}DeviceIndicesHint`);
  if (deviceHint) deviceHint.textContent = prefix === "flight"
      ? "使用所选矿工报告的 GPU 索引；留空会自动过滤核显并选择当前算法支持的独显。"
      : "留空会自动选择支持的独显；内置双挖须与主挖索引一致，两个独立 GPU 矿工须明确填写且互不重叠。";
  if (isXmrig) {
    elements.algorithm.value = "";
    elements.devices.value = "";
  } else if (isPearl) {
    elements.algorithm.value = "pearlhash";
    elements.devices.value = "";
  } else if (!preserveAlgorithm || !elements.algorithm.value) {
    elements.algorithm.value = minerAdapterDefaultAlgorithm(minerType, coin) || "";
  }
  syncManagedExecutionMode(prefix);
  syncNativeMinerFields(prefix);

  if (prefix === "flight") {
    const definition = managedMinerDefinition(minerType);
    $("#flightMinerVersionHint").textContent = definition
      ? `${definition.name} · ${managedMinerVersions(definition).length} 个版本`
      : "控制端暂未同步到可用版本。";
    $("#flightPackageHint").textContent = definition
      ? "GitHub 正式发布标为官方，预发布和上传包标为测试。"
      : "版本目录暂不可用。";
    $("#flightPearlGpuFields").classList.toggle("hidden", !isPearl);
    $("#flightPoolPasswordField").classList.toggle("hidden", isPearl);
    $("#flightPoolLabelText").textContent = isPearl
      ? "Pearl Proxy / Stratum TCP/SSL 地址"
      : "Stratum 矿池地址";
    const poolSchemes = minerAdapterDefinition(minerType)?.pool_schemes;
    const tcpOnlyPool = Array.isArray(poolSchemes) && poolSchemes.length > 0 && poolSchemes.every((scheme) => scheme === "stratum+tcp");
    $("#flightPool").placeholder = tcpOnlyPool ? "stratum+tcp://pool.example.com:3333" : "stratum+ssl://pool.example.com:443";
    $("#flightPoolHint").innerHTML = isPearl
      ? '<code>pearl://</code> 使用 Pearl Proxy；也可直接填写 <code>stratum+tcp://host:port</code> 或 <code>stratum+ssl://host:port</code>。请按矿池说明填写自己的地址，包含协议和端口。'
      : tcpOnlyPool
        ? '当前矿工仅支持 Stratum TCP；请填写 <code>stratum+tcp://host:port</code>，地址必须包含协议和端口。'
        : '必须包含协议和端口；使用 <code>stratum+ssl://</code> 或 <code>stratum+tls://</code> 时自动启用 TLS。';
    if (elements.gpuBackend) {
      const isAmd = isPearl && elements.gpuBackend.value === "amd";
      $("#flightCudaVariantField").classList.toggle("hidden", isAmd);
      elements.cudaVariant.disabled = !isPearl || isAmd;
      if (isAmd) elements.cudaVariant.value = "auto";
      elements.gpuBackend.disabled = !isPearl || elements.executionMode.value === "wsl";
    }
  } else {
    $("#flightSecondaryPearlGpuFields").classList.toggle("hidden", !isPearl);
    $("#flightSecondaryPoolPasswordField").classList.toggle("hidden", isPearl);
    $("#flightSecondaryPoolLabelText").textContent = isPearl
      ? "Pearl Proxy / Stratum TCP/SSL 地址"
      : "Stratum 矿池地址";
    const poolSchemes = minerAdapterDefinition(minerType)?.pool_schemes;
    const tcpOnlyPool = Array.isArray(poolSchemes) && poolSchemes.length > 0 && poolSchemes.every((scheme) => scheme === "stratum+tcp");
    $("#flightSecondaryPool").placeholder = isPearl ? "stratum+ssl://pool.example.com:443" : tcpOnlyPool ? "stratum+tcp://secondary-pool.example.com:3333" : "stratum+ssl://secondary-pool.example.com:443";
    $("#flightSecondaryPoolHint").innerHTML = isPearl
      ? '<code>pearl://</code> 使用 Pearl Proxy；也可直接填写 <code>stratum+tcp://host:port</code> 或 <code>stratum+ssl://host:port</code>。请按矿池说明填写自己的地址，包含协议和端口。'
      : tcpOnlyPool
        ? '当前矿工仅支持 Stratum TCP；请填写 <code>stratum+tcp://host:port</code>，地址必须包含协议和端口；独立矿工可使用与主矿工不同的矿池。'
        : '必须包含协议和端口；独立矿工可使用与主矿工不同的矿池。';
    const isAmd = isPearl && elements.gpuBackend.value === "amd";
    $("#flightSecondaryCudaVariantField").classList.toggle("hidden", isAmd);
    elements.cudaVariant.disabled = !isPearl || isAmd;
    if (isAmd) elements.cudaVariant.value = "auto";
    elements.gpuBackend.disabled = !isPearl || elements.executionMode.value === "wsl";
  }
  renderManagedVersionCompatibility(prefix);
  syncFlightGpuOcVisibility();
  syncManagedProtocolUI(prefix);
  if (prefix === "flightSecondary" && $("#flightMinerType").value.startsWith("imported-")) syncScriptGpuSplit();
}

function setManagedExtra(prefix, extra = {}, editing = false) {
  const elements = managedLegElements(prefix);
  if (elements.type.dataset) elements.type.dataset.storedOptions = Object.keys(extra).join(",");
  flightCliDrafts.set(elements.extraArgs,{seed:extra, editing});
  elements.extraArgs.value = "";
  elements.extraArgs.setCustomValidity("");
  resetAdapterSchemaOptionValues(prefix, extra);
  if (elements.gpuBackend) elements.gpuBackend.value = ["auto", "nvidia", "amd"].includes(extra.gpu_backend) ? extra.gpu_backend : "auto";
  if (elements.cudaVariant) elements.cudaVariant.value = ["auto", "cuda12", "cuda13"].includes(extra.cuda_variant) ? extra.cuda_variant : "auto";
}

function addFlightGpuOcRow(values = {}) {
  const row = document.createElement("div");
  row.className = "gpu-setting-row flight-gpu-oc-row";
  const value = (field, fallback = "") => escapeHtml(values[field] ?? fallback);
  const legacyIndex = Number.isInteger(values.index) ? String(values.index) : "";
  row.innerHTML = `<label>显卡型号匹配<input type="text" maxlength="96" ${legacyIndex ? "" : "required"} data-flight-gpu-field="model_match" value="${value("model_match")}" placeholder="例如 5080"><small data-flight-gpu-index-hint>${legacyIndex ? `旧配置：SRBMiner GPU ${escapeHtml(legacyIndex)}；填写型号即可升级` : "按实际显卡名称自动匹配"}</small></label>
    <label>Core Clock Offset (MHz)<input type="number" min="-2000" max="2000" step="1" data-flight-gpu-field="core_clock_offset_mhz" value="${value("core_clock_offset_mhz")}" placeholder="可选"><small>SRBMiner --gpu-coffset</small></label>
    <label>Lock Core Clock (MHz)<input type="number" min="100" max="5000" step="1" data-flight-gpu-field="core_clock_lock_mhz" value="${value("core_clock_lock_mhz")}" placeholder="可选"><small>SRBMiner 固定核心时钟</small></label>
    <label>Memory Clock Offset (MHz)<input type="number" min="-5000" max="5000" step="1" data-flight-gpu-field="memory_clock_offset_mhz" value="${value("memory_clock_offset_mhz")}" placeholder="可选"><small>SRBMiner --gpu-moffset</small></label>
    <label>Lock Memory Clock (MHz)<input type="number" min="100" max="20000" step="1" data-flight-gpu-field="memory_clock_lock_mhz" value="${value("memory_clock_lock_mhz")}" placeholder="可选"><small>固定显存时钟</small></label>
    <label>Power Limit (W)<input type="number" min="0" step="any" data-flight-gpu-field="power_limit_w" value="${value("power_limit_w")}" placeholder="可选"><small>最大功耗瓦数</small></label>
    <button class="icon-button remove-setting" type="button" data-remove-flight-gpu-row aria-label="删除此 GPU OC 设置">×</button>`;
  if (legacyIndex) row.dataset.legacyGpuIndex = legacyIndex;
  $("#flightGpuOcRows").append(row);
  $("[data-remove-flight-gpu-row]", row).addEventListener("click", () => row.remove());
  $("[data-flight-gpu-field=model_match]", row).addEventListener("input", (event) => {
    if (!event.target.value.trim()) return;
    delete row.dataset.legacyGpuIndex;
    event.target.required = true;
    $("[data-flight-gpu-index-hint]", row).textContent = "按实际显卡名称自动匹配";
  });
  updateFlightGpuOcIndexHints();
}

function collectFlightGpuOc() {
  const rows = $$(".flight-gpu-oc-row", $("#flightGpuOcRows"));
  if (!rows.length) return null;
  if (
    usesIntegratedSrbDual()
    && managedLegResource("flight") === "gpu"
    && managedLegResource("flightSecondary") === "gpu"
  ) {
    const primaryOrder = $("#flightDeviceIndices").value.split(",").map((item) => item.trim()).filter(Boolean);
    const secondaryOrder = $("#flightSecondaryDeviceIndices").value.split(",").map((item) => item.trim()).filter(Boolean);
    if ((primaryOrder.length || secondaryOrder.length) && primaryOrder.join(",") !== secondaryOrder.join(",")) {
      throw new Error("GPU 双挖的主挖与副挖必须填写完全相同且顺序一致的 GPU 索引。");
    }
  }
  const settings = rows.map((row, position) => {
    const modelMatch = $("[data-flight-gpu-field=model_match]", row).value.trim();
    let setting;
    if (modelMatch) {
      if (modelMatch.length > 96 || /[\u0000-\u001f\u007f]/.test(modelMatch)) {
        throw new Error(`第 ${position + 1} 行显卡型号匹配格式无效。`);
      }
      const matcherKey = modelMatch.toLowerCase().replace(/[^a-z0-9]+/g, "");
      if (matcherKey.length < 2) throw new Error(`第 ${position + 1} 行显卡型号至少包含两个字母或数字。`);
      setting = { model_match: modelMatch };
    } else if (row.dataset.legacyGpuIndex !== undefined) {
      const index = Number(row.dataset.legacyGpuIndex);
      if (!Number.isInteger(index) || index < 0 || index > 31) throw new Error(`第 ${position + 1} 行旧 GPU Index 无效。`);
      setting = { index };
    } else {
      throw new Error(`第 ${position + 1} 行请填写显卡型号，例如 5080、5070 或 5060 Ti。`);
    }
    const fields = ["core_clock_offset_mhz", "core_clock_lock_mhz", "memory_clock_offset_mhz", "memory_clock_lock_mhz", "power_limit_w"];
    fields.forEach((field) => {
      const input = $(`[data-flight-gpu-field=${field}]`, row);
      const raw = input.value.trim();
      if (input.validity?.badInput) throw new Error(`第 ${position + 1} 行 ${field} 超出允许范围。`);
      if (raw !== "") {
        const number = Number(raw);
        if (!gpuOcNumberIsValid(number, field) || !input.checkValidity()) throw new Error(`第 ${position + 1} 行 ${field} 超出允许范围。`);
        setting[field] = number;
      }
    });
    if (Object.keys(setting).length === 1) throw new Error(`第 ${position + 1} 行 GPU OC 至少填写一项调节值，或删除该行。`);
    return setting;
  });
  const locatorModes = new Set(settings.map((setting) => (setting.model_match ? "model" : "index")));
  if (locatorModes.size !== 1) {
    throw new Error("旧索引 OC 与型号匹配 OC 不能混用；请为旧行填写显卡型号后再保存。");
  }
  const targetKeys = settings.map((setting) => (
    setting.model_match
      ? `model:${setting.model_match.toLowerCase().replace(/[^a-z0-9]+/g, "")}`
      : `index:${setting.index}`
  ));
  if (new Set(targetKeys).size !== settings.length) {
    throw new Error("GPU OC 不能重复填写同一个显卡型号匹配规则。");
  }
  const controlSignatures = new Set(settings.map((setting) => Object.keys(setting).filter((field) => !["index", "model_match"].includes(field)).sort().join(",")));
  if (controlSignatures.size !== 1) {
    throw new Error("所有 GPU OC 行必须填写相同的控制列；数值可以逐卡不同。");
  }
  return { vendor: "nvidia", settings };
}

function setFlightAlgorithmValue(selector, algorithm) {
  const select = $(selector);
  const value = String(algorithm || "").toLowerCase();
  if (value && ![...select.options].some((option) => option.value === value)) {
    const option = new Option(`${value} · 历史算法`, value);
    option.dataset.historyAlgorithm = "true";
    select.add(option);
  }
  select.value = value;
}

function flightSheetMigrationReason(sheet) {
  if (!sheet) return "";
  if (sheet.miner_type === "imported") return importedFlightIssue(sheet);
  if (sheet.miner_type === "generic") return "旧版 generic / profile 飞行表";
  const unsupported = [sheet.miner_type, sheet.secondary?.miner_type].find(
    (minerType) => minerType && minerType !== "generic" && !minerAdapterDefinition(minerType),
  );
  return unsupported ? `${RETIRED_MINER_LABELS[unsupported] || unsupported} 适配器已退休或当前不可用` : "";
}

function setFlightFormHistoricalReadOnly(readOnly) {
  state.flightHistoricalReadOnly = Boolean(readOnly);
  const form = $("#flightForm");
  $$('input, select, textarea, button', form).forEach((element) => {
    if (element.matches('[data-close-dialog], #migrateFlightButton')) return;
    element.disabled = Boolean(readOnly);
  });
  $("#createFlightButton").disabled = Boolean(readOnly);
}

function beginFlightMigrationCopy() {
  const source = state.flightSheets.find((item) => item.id === state.flightMigrationSourceId);
  if (!source || !state.flightHistoricalReadOnly) return;
  state.editingFlightSheetId = null;
  setFlightFormHistoricalReadOnly(false);
  $("#flightDialogTitle").textContent = "迁移飞行表副本";
  $("#flightName").value = `${String(source.name || "历史飞行表").replace(/（迁移副本）$/, "")}（迁移副本）`;
  $("#migrateFlightButton").classList.add("hidden");
  $("#createFlightButton").textContent = "创建迁移副本";
  $("#flightLegacyNoticeText").textContent = "正在创建一个全新的飞行表副本；原历史记录不会修改。请明确选择当前支持的矿工，再逐项核对版本、钱包、矿池、算法和软件参数。";
  $("#flightError").textContent = "历史矿工身份已保留；请选择当前支持的矿工后再创建副本。";
  setSecondaryEnabled($("#flightSecondaryEnabled").checked);
  syncManagedLeg("flight", { preserveAlgorithm: true, selectedVersion: $("#flightMinerVersion").value });
  if ($("#flightSecondaryEnabled").checked) {
    syncSecondaryMode({ preserveAlgorithm: true, selectedVersion: $("#flightSecondaryMinerVersion").value });
  } else {
    syncManagedLeg("flightSecondary", { preserveAlgorithm: true, selectedVersion: $("#flightSecondaryMinerVersion").value });
  }
}

function openFlightDialog(sheetId = null) {
  if (!state.wallets.length) {
    toast("请先添加一个公开钱包地址", "error");
    showPage("wallets");
    return;
  }
  closeFlightMinerConfig({ restoreFocus: false });
  $("#flightForm").reset();
  if ($("#flightDeviceIndices").required) syncScriptGpuSplit();
  for (const prefix of ["flight","flightSecondary"]) {
    for (const key of ["scriptKey","scriptSha","scriptResource","currentAlgorithm"]) delete $(`#${prefix}MinerType`).dataset[key];
  }
  $("#flightError").textContent = "";
  const sheet = sheetId ? state.flightSheets.find((item) => item.id === sheetId) : null;
  resetResourceEditor($("#createFlightButton"), sheet);
  state.editingFlightSheetId = sheet?.id || null;
  state.flightMigrationSourceId = null;
  state.flightHistoricalReadOnly = false;
  setFlightFormHistoricalReadOnly(false);
  $("#flightLegacyNotice").classList.add("hidden");
  $("#migrateFlightButton").classList.add("hidden");
  $("#flightDialogTitle").textContent = sheet ? "编辑飞行表" : "新建飞行表";
  const syncNote = $("#flightSyncNote");
  if (syncNote) {
    const usage = Number.isSafeInteger(sheet?.configured_device_count) ? `已配置 ${sheet.configured_device_count} 台设备。` : "";
    syncNote.textContent = sheet
      ? `${usage}仅改名称不会下发。运行参数修改后，已排队的同一张表将更新配置。其他设备确认正在使用此表挖矿后同步。`
      : "选择矿工、钱包和矿池。保存后可在设备详情中应用飞行表。";
  }
  $("#createFlightButton").textContent = sheet ? "保存修改" : "保存飞行表";
  $("#flightWorker").value = "%WORKER_NAME%";
  $("#flightPoolPassword").value = "x";
  $("#flightSecondaryPoolPassword").value = "x";
  for (const prefix of ["flight", "flightSecondary"]) delete $(`#${prefix}PoolPassword`).dataset.dirty;
  $("#flightWallet").innerHTML = walletOptions();
  $("#flightSecondaryWallet").innerHTML = walletOptions();
  populateManagedMinerTypeSelect("flight", "xmrig");
  $("#flightExecutionMode").value = "native";
  $("#flightSecondaryMode").value = "independent";
  populateManagedMinerTypeSelect("flightSecondary", "pearlminer");
  $("#flightSecondaryExecutionMode").value = "native";
  $("#flightSecondaryMinerType").disabled = false;
  $("#flightSecondaryMinerVersion").disabled = false;
  $$("option[data-history-algorithm]", $("#flightForm")).forEach((option) => option.remove());
  $("#flightGpuOcRows").innerHTML = "";
  setManagedExtra("flight");
  setManagedExtra("flightSecondary");
  setSecondaryEnabled(false);
  ["#flightAdvanced", "#flightSecondaryAdvanced"].forEach((selector) => {
    const details = $(selector);
    if (details) details.open = false;
  });

  if (sheet) {
    const primaryType = sheet.miner_type === "imported" ? sheet.miner_profile || "imported-missing" : sheet.miner_type || "generic";
    populateManagedMinerTypeSelect("flight", primaryType);
    $("#flightName").value = sheet.name || "";
    $("#flightMinerType").value = primaryType;
    $("#flightExecutionMode").value = sheet.execution_mode === "wsl" ? "wsl" : "native";
    $("#flightWallet").value = sheet.wallet_id;
    $("#flightPool").value = sheet.pool_url || "";
    setFlightAlgorithmValue("#flightAlgorithm", sheet.algorithm);
    $("#flightPoolPassword").value = sheet.pool_password ?? "x";
    $("#flightPoolPassword").dataset.dirty = "true";
    $("#flightDeviceIndices").value = (sheet.device_indices || []).join(",");
    $("#flightWorker").value = normalizeWorkerNameTemplate(sheet.worker_name_template || "%WORKER_NAME%");
    setManagedExtra("flight", sheet.extra_config || {}, true);
    const gpuOc = sheet.gpu_oc && typeof sheet.gpu_oc === "object" ? sheet.gpu_oc : null;
    if (gpuOc?.vendor === "nvidia" && Array.isArray(gpuOc.settings)) {
      gpuOc.settings.forEach((setting) => addFlightGpuOcRow(setting));
      if (gpuOc.settings.length) $("#flightAdvanced").open = true;
    }
    if (sheet.secondary) {
      const secondaryType = sheet.secondary.miner_type || "srbminer";
      const selection = secondaryType === "imported" ? sheet.secondary.miner_profile || "imported-missing" : secondaryType;
      populateManagedMinerTypeSelect("flightSecondary", selection);
      const secondaryMode = ["integrated", "independent"].includes(sheet.secondary_mode)
        ? sheet.secondary_mode
        : "independent";
      $("#flightSecondaryMode").value = secondaryMode;
      $("#flightSecondaryMinerType").value = selection;
      $("#flightSecondaryExecutionMode").value = (sheet.secondary.execution_mode || sheet.secondary_execution_mode) === "wsl" ? "wsl" : "native";
      $("#flightSecondaryWallet").value = sheet.secondary.wallet_id;
      $("#flightSecondaryPool").value = sheet.secondary.pool_url || "";
      setFlightAlgorithmValue("#flightSecondaryAlgorithm", sheet.secondary.algorithm);
      $("#flightSecondaryPoolPassword").value = sheet.secondary.pool_password ?? "x";
      $("#flightSecondaryPoolPassword").dataset.dirty = "true";
      $("#flightSecondaryDeviceIndices").value = (sheet.secondary.device_indices || []).join(",");
      setManagedExtra("flightSecondary", sheet.secondary.extra_config || {}, true);
      setSecondaryEnabled(true);
    }
  }
  const primarySelection = sheet?.miner_version;
  syncManagedLeg("flight", { preserveAlgorithm: Boolean(sheet), selectedVersion: primarySelection || "", resetVersion: !primarySelection });
  if (sheet?.secondary) {
    syncSecondaryMode({
      preserveAlgorithm: true,
      selectedVersion: sheet.secondary.miner_version || "",
      resetVersion: !sheet.secondary.miner_version,
    });
  } else {
    syncManagedLeg("flightSecondary", { resetVersion: true });
  }
  const migrationReason = flightSheetMigrationReason(sheet);
  if (sheet && migrationReason) {
    state.flightMigrationSourceId = sheet.id;
    $("#flightDialogTitle").textContent = "查看历史飞行表";
    $("#flightLegacyNotice").classList.remove("hidden");
    $("#flightLegacyNoticeText").textContent = `${migrationReason}。原矿工身份与历史记录已保留，当前只读。创建副本时必须明确改选当前支持的矿工，原记录不会被覆盖。`;
    $("#migrateFlightButton").classList.remove("hidden");
    $("#createFlightButton").textContent = "历史记录只读";
    $("#flightError").textContent = "如需继续使用，请点击“迁移为副本”，明确选择当前矿工并核对配置。";
    setFlightFormHistoricalReadOnly(true);
  }
  $("#flightSavedPool").value = "";
  $("#flightSecondarySavedPool").value = "";
  populateSavedPoolSelectors();
  $("#flightDialog").showModal();
  $("#flightForm").scrollTop = 0;
}

function parseDeviceIndices(selector, label) {
  const raw = $(selector).value.trim();
  if (!raw) return [];
  const parts = raw.split(",").map((value) => value.trim());
  if (parts.some((value) => !/^\d+$/.test(value))) throw new Error(`${label}只能填写 0–31 的 GPU 索引，并用逗号分隔。`);
  const values = parts.map(Number);
  if (values.some((value) => !Number.isInteger(value) || value < 0 || value > 31)) throw new Error(`${label}只能填写 0–31 的 GPU 索引，并用逗号分隔。`);
  if (new Set(values).size !== values.length) throw new Error(`${label}不能包含重复的 GPU 索引。`);
  return values;
}

function sameGpuIndices(left, right) {
  if (left.length !== right.length) return false;
  return left.every((index, position) => index === right[position]);
}

function validateSrbDualFlight(primary, secondary) {
  if (primary.miner_version !== secondary.miner_version) {
    throw new Error("SRBMiner 双挖的主挖和副挖必须使用同一个矿工版本。");
  }
  const primaryAlgorithm = String(primary.algorithm || "").toLowerCase();
  const secondaryAlgorithm = String(secondary.algorithm || "").toLowerCase();
  if (primaryAlgorithm === "randomx" && secondaryAlgorithm === "randomx") {
    throw new Error("SRBMiner 双挖不能同时选择两个 RandomX CPU 算法。");
  }
  const pr = minerAdapterAlgorithmResource("srbminer", primaryAlgorithm, primary.extra_config?.resource_kind);
  const sr = minerAdapterAlgorithmResource("srbminer", secondaryAlgorithm, secondary.extra_config?.resource_kind);
  const supported = srbDualPairSupported(primaryAlgorithm, secondaryAlgorithm, pr, sr);
  if (!supported) {
    throw new Error(`SRBMiner 不支持该双挖组合：${primaryAlgorithm} + ${secondaryAlgorithm}。`);
  }
  const threadsRule = minerAdapterDefinition("srbminer")?.periodic_cpu_threads_rule;
  if (threadsRule?.requires_matching_automatic_status
      && threadsRule.primary_algorithms?.includes(primaryAlgorithm)
      && threadsRule.resources?.length === 2
      && [pr, sr].every((resource, index) => resource === threadsRule.resources[index])
      && (primary.extra_config?.[threadsRule.option] == null) !== (secondary.extra_config?.[threadsRule.option] == null)) {
    throw new Error(threadsRule.hint || threadsRule.message);
  }
  if (pr === "gpu" && sr === "gpu"
      && !sameGpuIndices(primary.device_indices, secondary.device_indices)) {
    throw new Error("GPU + GPU 双挖的主挖和副挖必须使用相同顺序的 GPU 索引。");
  }
}

function validateIntegratedDualFlight(primary, secondary) {
  const adapter = minerAdapterDefinition(primary.miner_type);
  const name = adapter?.display_name || primary.miner_type;
  if (!minerAdapterHasCapability(primary.miner_type, "integrated_dual") || secondary.miner_type !== primary.miner_type) {
    throw new Error(`${name} 内置双挖要求主挖与第二矿工使用同一个支持内置双挖的矿工。`);
  }
  if (primary.miner_version !== secondary.miner_version) throw new Error(`${name} 内置双挖必须使用同一个矿工版本。`);
  if (primary.miner_type === "srbminer") {
    validateSrbDualFlight(primary, secondary);
    return;
  }
  const primaryAlgorithm = String(primary.algorithm || "").toLowerCase();
  const secondaryAlgorithm = String(secondary.algorithm || "").toLowerCase();
  if (!(adapter?.dual_algorithm_pairs || []).some((pair) => pair[0] === primaryAlgorithm && pair[1] === secondaryAlgorithm)) {
    throw new Error(`${name} 不支持所选算法的内置双挖顺序：${primaryAlgorithm} + ${secondaryAlgorithm}。`);
  }
}

function editingFlightVersionIsUnchanged(prefix, minerType, minerVersion) {
  if (!state.editingFlightSheetId) return false;
  const sheet = state.flightSheets.find((item) => item.id === state.editingFlightSheetId);
  if (!sheet) return false;
  const original = prefix === "flight" ? sheet : sheet.secondary;
  if (!original) return false;
  const originalType = prefix === "flight" ? sheet.miner_type : (original.miner_type || "srbminer");
  return originalType === minerType && String(original.miner_version || "") === String(minerVersion);
}

function buildManagedLeg(prefix, label) {
  const elements = managedLegElements(prefix);
  const minerType = elements.type.value;
  if (minerType.startsWith("imported-")) return buildImportedLeg(elements);
  if (!minerAdapterDefinition(minerType)) throw new Error(`${label}矿工 ${RETIRED_MINER_LABELS[minerType] || minerType || "未知"} 已退休或不受支持；请明确选择当前支持的矿工。`);
  const adapterOptions = minerAdapterOptionNames(minerType);
  const minerVersion = elements.version.value;
  const poolUrl = $(`#${prefix}Pool`).value.trim();
  const coin = elements.wallet.selectedOptions[0]?.dataset.coin?.toUpperCase() || "";
  const executionMode = elements.executionMode?.value === "wsl" ? "wsl" : "native";
  if (!minerVersion) throw new Error(`${label}没有可用的矿工版本。`);
  if (!managedVersionIsAvailable(minerType, minerVersion) && !editingFlightVersionIsUnchanged(prefix, minerType, minerVersion)) {
    throw new Error(`${label}矿工版本 ${minerVersion} 当前不可下载或未在控制端缓存；请选择当前可用版本。`);
  }
  if (minerType === "xmrig" && coin !== "XMR") throw new Error(`${label}使用 XMRig 时必须选择 XMR 钱包。`);
  if (minerType === "pearlminer" && coin !== "PEARL") throw new Error(`${label}使用 Pearl Miner 时必须选择 PEARL 钱包。`);
  let algorithm = minerType === "xmrig"
    ? null
    : (elements.algorithm.value || minerAdapterDefaultAlgorithm(minerType, coin) || null);
  if (minerType !== "xmrig" && !algorithm) throw new Error(`${label}币种没有内置推荐算法，请在高级设置中选择算法。`);
  if (executionMode === "wsl" && !managedLegSupportsWsl(prefix)) {
    throw new Error(`${label}只有 Windows GPU 矿工可以使用 WSL；XMRig、CPU 任务和内置双挖必须使用本机原生模式。`);
  }
  if (executionMode === "wsl" && managedVersionEntry(minerType, minerVersion) && !managedVersionWslAsset(minerType, minerVersion)) {
    throw new Error(`${label}矿工版本 ${minerVersion} 没有可供 WSL 使用的 Linux NVIDIA 包。`);
  }
  if (executionMode === "wsl" && minerType === "pearlminer" && elements.gpuBackend.value !== "nvidia") {
    throw new Error(`${label}的 WSL 模式当前只支持 Linux NVIDIA 矿工包。`);
  }
  const contextReason = managedLegProtocolReason(prefix);
  if (contextReason) throw new Error(`${label}${contextReason}`);
  const extraConfig = {};
  if (adapterOptions.has("gpu_backend")) extraConfig.gpu_backend = elements.gpuBackend.value;
  if (adapterOptions.has("cuda_variant")) {
    extraConfig.cuda_variant = adapterOptions.has("gpu_backend") && elements.gpuBackend.value === "amd" ? "auto" : elements.cudaVariant.value;
  }
  Object.assign(extraConfig, collectAdapterSchemaOptions(prefix), readFlightCli(elements));
  return {
    miner_type: minerType,
    miner_version: minerVersion,
    execution_mode: executionMode,
    coin,
    wallet_id: elements.wallet.value,
    pool_url: poolUrl,
    miner_profile: "default",
    miner_package_id: null,
    algorithm,
    // The form is initialized to "x", but an operator may deliberately clear
    // it for a pool that requires an empty password.  Do not turn that valid
    // explicit value back into the default during serialization.
    pool_password: $(`#${prefix}PoolPassword`).value,
    device_indices: minerAdapterHasCapability(minerType, "device_selection") ? parseDeviceIndices(`#${prefix}DeviceIndices`, `${label} GPU 索引`) : [],
    extra_config: extraConfig,
  };
}

async function saveFlightSheet() {
  const button = $("#createFlightButton");
  $("#flightError").textContent = "";
  if (state.flightHistoricalReadOnly) {
    $("#flightError").textContent = "历史飞行表为只读；请先明确点击“迁移为副本”。";
    return;
  }
  let primary;
  let secondary;
  let secondaryMode = "integrated";
  let gpuOc;
  try {
    primary = buildManagedLeg("flight", "主挖");
    secondary = null;
    if ($("#flightSecondaryEnabled").checked) {
      secondaryMode = flightSecondaryMode();
      secondary = buildManagedLeg("flightSecondary", "副挖");
      if (primary.miner_type === "imported") {
        const issue = scriptDualIssue(primary, secondary, secondaryMode);
        if (issue) throw new Error(issue);
      } else if (secondary.miner_type === "imported") {
        throw new Error("请先选择 SRBMiner 脚本作为主挖。");
      } else if (secondaryMode === "integrated") {
        secondary.miner_version = primary.miner_version;
        validateIntegratedDualFlight(primary, secondary);
      }
    }
    gpuOc = flightGpuOcIsSupported() ? collectFlightGpuOc() : null;
  } catch (error) {
    $("#flightError").textContent = error.message;
    return;
  }
  const current = beginResourceSave(button);
  if (!current) return;
  const editing = state.editingFlightSheetId;
  const migrating = Boolean(!editing && state.flightMigrationSourceId);
  try {
    const prepareGithub = primary.script_origin==="github" || secondary?.script_origin==="github";
    if (prepareGithub) button.textContent="正在核对 GitHub 原包…";
    const result = await api(editing ? `/api/flight-sheets/${encodeURIComponent(editing)}` : "/api/flight-sheets", {
      method: editing ? "PUT" : "POST",
      headers: editorHeaders(button, editing, state.flightSheets),
      ...(prepareGithub ? {timeoutMs:300000} : {}),
      body: {
        name: $("#flightName").value.trim(),
        ...primary,
        worker_name_template: validateWorkerNameTemplate($("#flightWorker").value),
        gpu_oc: gpuOc,
        secondary_mode: secondaryMode,
        secondary,
      },
    });
    if (!current()) return;
    $("#flightDialog").close();
    state.editingFlightSheetId = null;
    state.flightMigrationSourceId = null;
    state.flightHistoricalReadOnly = false;
    toast(editing ? configurationSaveMessage("飞行表", result.reapply) : (migrating ? "迁移副本已创建；原飞行表保持不变" : "飞行表已保存"));
    await refreshAll(true);
  } catch (error) {
    if (current()) $("#flightError").textContent = error.message;
  } finally {
    if (current()) {
      button.disabled = false;
      button.textContent = state.flightMigrationSourceId ? "创建迁移副本" : (editing ? "保存修改" : "保存飞行表");
    }
  }
}

async function deleteResource(kind, id) {
  const resources = {
    wallet: { path: "/api/wallets", label: "钱包" },
    pool: { path: "/api/pools", label: "矿池" },
    minerPackage: { path: "/api/miner-packages", label: "矿工软件包" },
    flight: { path: "/api/flight-sheets", label: "飞行表" },
  };
  const resource = resources[kind];
  if (!resource || !window.confirm(`确认删除此${resource.label}？`)) return;
  const epoch = state.authEpoch, token = state.token;
  const current = () => state.authEpoch === epoch && state.token === token;
  try {
    const result = await api(`${resource.path}/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!current()) return;
    if (kind === "minerPackage" && result?.status === "cleanup_pending") {
      toast(result.detail || "矿工包已从列表移除，磁盘文件待清理。", "error");
    } else {
      toast(`${resource.label}已删除`);
    }
    await refreshAll(true);
  } catch (error) {
    if (current()) toast(error.message, "error");
  }
}

function openDeploy(type) {
  const agent = state.selectedAgent;
  if (!agent || type !== "flight") return;
  const preparationReason = deviceRuntimePreparationReason(agent);
  if (preparationReason) { toast(preparationReason, "error"); return; }
  const profiles = state.flightSheets;
  if (!profiles.length) {
    toast("还没有可用的飞行表", "error");
    return;
  }
  state.selectedDeployType = type;
  state.deployAgentId = agent.id;
  $("#deployTitle").textContent = "应用飞行表";
  $("#deployDescription").textContent = `选择要下发到 ${agent.name} 的飞行表。第二矿工会按飞行表模式以内置双挖或独立进程启动；Agent 会再次检查软件包、资源隔离与额外字段。`;
  $("#deploySelectLabel").firstChild.textContent = "选择飞行表";
  state.deployView = {};
  syncFlightChoices(false, true);
  $("#deployWarning").classList.add("hidden");
  $("#deployError").textContent = "";
  syncDeploySelection();
  $("#deployDialog").showModal();
}

async function submitDeploy() {
  const agent = state.agents.find(item => item.id === state.selectedAgent?.id);
  if (!agent || state.selectedDeployType !== "flight" || state.flightRequests.has(agent.id)
      || !$("#deployDialog").open || !state.deployView) return;
  const {eligible, reason, revision} = syncDeploySelection();
  const profileId = $("#deploySelect").value;
  if (!profileId) return;
  if (!eligible) { $("#deployError").textContent = reason; return; }

  const request = {epoch: state.authEpoch, view: state.deployView};
  const current = () => state.authEpoch === request.epoch && state.deployView === request.view
    && state.selectedAgent?.id === agent.id && $("#deployDialog").open && $("#deploySelect").value === profileId;
  state.flightRequests.set(agent.id, request);
  $("#deployError").textContent = "";
  syncDeploySelection();
  try {
    await api(`/api/agents/${encodeURIComponent(agent.id)}/flight-sheets/${encodeURIComponent(profileId)}/apply`, {
      method: "POST", headers: {"X-RigPilot-Flight-Revision": revision},
    });
    if (request.epoch !== state.authEpoch) return;
    if (current()) {
      $("#deployDialog").close();
      closeDrawer();
    }
    toast(`${agent.name} 的飞行表任务已进入队列`);
    await refreshAll(true);
  } catch (error) {
    if (request.epoch !== state.authEpoch) return;
    if (current()) $("#deployError").textContent = error.message;
    else toast(`${agent.name} 的飞行表提交失败 · ${error.message}`, "error");
    if (error.status === 409) await refreshAll(true);
  } finally {
    if (state.flightRequests.get(agent.id) === request) {
      state.flightRequests.delete(agent.id);
      if (state.deployAgentId === agent.id && $("#deployDialog").open) syncDeploySelection();
    }
  }
}

async function createUser() {
  const button = $("#createUserButton");
  const dialog = $("#userDialog");
  if (!dialog.open || state.user?.role !== "admin" || button.disabled) return;
  const username = $("#newUsername").value.trim();
  const role = $("#newRole").value;
  $("#userError").textContent = "";
  if (role === "admin" && !window.confirm(`确认将“${username}”创建为管理员？该账号可以管理用户和设备。`)) return;
  const current = beginResourceSave(button);
  if (!current) return;
  const epoch = state.authEpoch;
  try {
    await api("/api/users", { method: "POST", body: {username, password: $("#newPassword").value, role} });
    if (epoch !== state.authEpoch) return;
    if (current() && dialog.open) dialog.close();
    toast(`用户“${username}”已创建`);
    await refreshAll(true);
  } catch (error) {
    if (epoch !== state.authEpoch) return;
    if (current() && dialog.open) $("#userError").textContent = error.message;
    else toast(`用户“${username}”创建失败 · ${error.message}`, "error");
  } finally {
    if (current()) button.disabled = false;
  }
}

function bindConsoleNavigation() {
  const app = $("#appView");
  const nav = $("#mainSidebar .nav-list");
  const drawer = $("#deviceDrawer");
  let frame = 0;
  let opener = null;
  const syncEdges = () => {
    frame = 0;
    const left = nav.scrollLeft > 1;
    const right = nav.scrollWidth - nav.clientWidth - nav.scrollLeft > 1;
    const clipped = left ? (right ? "both" : "start") : right ? "end" : "";
    if (nav.dataset.clipped !== clipped) nav.dataset.clipped = clipped;
  };
  const queueEdges = () => { if (!frame) frame = requestAnimationFrame(syncEdges); };
  nav.addEventListener("scroll", queueEdges, {passive:true});
  nav.addEventListener("keydown", event => {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.isComposing) return;
    const step = {ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1}[event.key];
    if (!step && !["Home","End"].includes(event.key)) return;
    const items = $$(".nav-item", nav).filter(button => !button.disabled && button.getClientRects().length);
    const index = items.indexOf(event.target);
    if (index < 0) return;
    event.preventDefault();
    const next = step ? (index + step + items.length) % items.length : event.key === "End" ? items.length - 1 : 0;
    items[next].focus();
  });
  if (typeof ResizeObserver === "function") new ResizeObserver(queueEdges).observe(nav);
  else nav.ownerDocument.defaultView?.addEventListener("resize", queueEdges, {passive:true});
  state.syncNavigation = queueEdges;
  queueEdges();

  state.setDrawerFocus = (open, agentId) => {
    if (open) {
      if (!app.inert) opener = document.activeElement;
      drawer.inert = false;
      app.inert = true;
      $("[data-close-drawer]", drawer).focus({preventScroll:true});
    } else {
      const restore = app.inert && state.user && !app.classList.contains("hidden");
      app.inert = false;
      drawer.inert = true;
      if (restore && !$("dialog[open]")) {
        const row = $$("#deviceTableBody tr[data-agent-id]").find(el => el.dataset.agentId === agentId);
        const target = opener?.isConnected && app.contains(opener) && opener.getClientRects().length
          ? opener : row || $(".nav-item.active");
        target?.focus({preventScroll:true});
      }
      opener = null;
    }
  };
  const bar = $(".topbar");
  const refresh = $("#refreshButton");
  const health = $("#mainSidebar .secure-pill");
  const status = $(".secure-label", health);
  const stale = $("#syncIssue");
  state.showSyncStatus = (failed, partial = false) => {
    const message = failed ? "设备列表未刷新，已保留上次数据" : partial ? "部分数据未刷新" : "";
    const feedback = message ? message + "，点击重试" : "";
    if (message) {
      bar.dataset.sync = "stale";
      health.dataset.sync = "stale";
    } else {
      delete bar.dataset.sync;
      delete health.dataset.sync;
    }
    const caption = message || "控制平面运行中";
    if (status.textContent !== caption) status.textContent = caption;
    if (stale.textContent !== message) stale.textContent = message;
    refresh.title = feedback || "刷新";
    refresh.setAttribute("aria-label", feedback || "刷新设备数据");
  };
}

function bindEvents() {
  bindConsoleNavigation();
  bindScriptLibrary();
  bindOcManager();
  $("#logoutButton").addEventListener("click", () => logout());
  $("#fleetNodeVisibility").addEventListener("click", () => {
    if (state.page !== "devices" || !state.user) return;
    state.fleetNodesVisible = !state.fleetNodesVisible;
    renderDevices();
  });
  $("#refreshButton").addEventListener("click", () => refreshAll());
  $("#clearAgentUpdateHistoryButton").addEventListener("click", clearAgentUpdateHistory);
  $("#drawerContent").addEventListener("input", (event) => {
    if (event.target.id === "agentDisplayName") event.target.dataset.dirty = "true";
  });
  $("#drawerContent").addEventListener("click", (event) => {
    if (event.target.closest("[data-oc-templates]")) {
      openOcTemplates();
      return;
    }
    const report = event.target.closest("[data-oc-report]");
    if (report) {
      openOcReport(report.dataset.ocReport, Number(report.dataset.ocIndex));
      return;
    }
    if (event.target.closest("[data-controller-node-open]")) {
      openControllerNodeDialog();
      return;
    }
    const filter = event.target.closest("[data-activity-filter]");
    if (filter && state.deviceLog && state.deviceLog.agentId === state.selectedAgent?.id) {
      state.deviceLog.filter = filter.dataset.activityFilter;
      renderDeviceActivity(true);
      return;
    }
    if (event.target.closest("#refreshDeviceLog")) {
      loadDeviceActivity(state.selectedAgent?.id, {force:true});
      return;
    }
    const gpuButton = event.target.closest('[data-device-gpu-oc]');
    if (gpuButton && $("#drawerContent").contains(gpuButton)) {
      openDeviceGpuOc(Number(gpuButton.dataset.deviceGpuOc));
      return;
    }
    const commandButton = event.target.closest('[data-device-command-operation]');
    if (commandButton && $("#drawerContent").contains(commandButton)) {
      controlRemoteCommand(commandButton.dataset.commandId, commandButton.dataset.deviceCommandOperation, commandButton.dataset.commandName, commandButton);
    }
  });
  $$(".nav-item[data-page]").forEach((button) => button.addEventListener("click", () => showPage(button.dataset.page)));
  $$('[data-open-enroll]').forEach((button) => button.addEventListener("click", openEnroll));
  $$('[data-close-dialog]').forEach((button) => button.addEventListener("click", () => button.closest("dialog")?.close()));
  $("#liveMinerLogDialog").addEventListener("close", stopLiveMinerLogs);
  $("#minerCacheForm").addEventListener("submit", cleanupMinerCache);
  $("#rescanMinerCacheButton").addEventListener("click", scanMinerCache);
  $("#closeMinerCacheDialogButton").addEventListener("click", closeMinerCacheCleanup);
  $("#minerCacheDialog").addEventListener("close", () => {
    state.minerCacheCleanupToken += 1;
    state.minerCacheCleanup = null;
  });
  $("#miningResidueForm").addEventListener("submit", cleanupMiningResidue);
  $("#rescanMiningResidueButton").addEventListener("click", scanMiningResidue);
  $("#closeMiningResidueDialogButton").addEventListener("click", closeMiningResidueRepair);
  $("#miningResidueDialog").addEventListener("cancel", (event) => {
    if (["cleaning", "restarting"].includes(state.miningResidueRepair?.phase)) {
      event.preventDefault();
      toast("修复任务正在设备上执行，完成前不能关闭此窗口", "error");
    }
  });
  $("#miningResidueDialog").addEventListener("close", () => {
    state.miningResidueRepairToken += 1;
    state.miningResidueRepair = null;
  });
  $("#enrollDialog").addEventListener("close", clearEnrollmentSecrets);
  $("#clearLiveMinerLogsButton").addEventListener("click", clearLiveMinerLogs);
  $("#pauseLiveMinerLogsButton").addEventListener("click", toggleLiveMinerLogPause);
  $("#liveMinerLogSearch").addEventListener("input", (event) => {
    if (!state.liveMinerLog) return;
    state.liveMinerLog.search = event.target.value;
    renderLiveMinerLogs();
  });
  $("#liveMinerLogKind").addEventListener("change", (event) => {
    if (!state.liveMinerLog) return;
    state.liveMinerLog.kind = event.target.value;
    renderLiveMinerLogs();
  });
  $("#liveMinerLogOutput").addEventListener("scroll", updateLiveMinerLogPosition, { passive: true });
  $("#latestLiveMinerLogsButton").addEventListener("click", () => {
    const output = $("#liveMinerLogOutput");
    output.scrollTop = output.scrollHeight;
    output.focus({ preventScroll: true });
  });
  $("#liveMinerLogTabs").addEventListener("click", (event) => {
    const tab = event.target.closest("[data-tab]");
    const session = state.liveMinerLog;
    if (!tab || !session) return;
    session.activeTab = tab.dataset.tab || "all";
    renderLiveMinerLogs();
  });
  $("#enrollMode").addEventListener("change", updateEnrollmentMode);
  $("#replacementAgent").addEventListener("change", updateReplacementConfirmationHint);
  $("#enrollForm").addEventListener("submit", (event) => { event.preventDefault(); if (event.currentTarget.reportValidity()) generateEnrollmentToken(); });
  $("#actionForm").addEventListener("submit", (event) => { event.preventDefault(); if (event.currentTarget.reportValidity()) submitAction(); });
  $("#userForm").addEventListener("submit", (event) => { event.preventDefault(); if (event.currentTarget.reportValidity()) createUser(); });
  $("#walletForm").addEventListener("submit", (event) => { event.preventDefault(); if (event.currentTarget.reportValidity()) saveWallet(); });
  $("#poolForm").addEventListener("submit", (event) => { event.preventDefault(); if (event.currentTarget.reportValidity()) savePool(); });
  $("#poolDialog").addEventListener("close", () => { if (!$("#poolDialog").open) state.editingPoolId = null; });
  $("#minerPackageForm").addEventListener("submit", (event) => { event.preventDefault(); if (event.currentTarget.reportValidity()) createMinerPackage(); });
  $("#agentReleaseForm").addEventListener("submit", (event) => { event.preventDefault(); if (event.currentTarget.reportValidity()) uploadAgentRelease(); });
  $("#agentReleasePlatform").addEventListener("change", syncAgentReleasePlatform);
  $("#agentReleaseFile").addEventListener("change", (event) => {
    const file = event.currentTarget.files[0];
    $("#agentReleaseFileName").textContent = file ? `${file.name} · ${formatBytes(file.size)}` : "尚未选择文件";
  });
  $("#agentReleasePlatformFilter").addEventListener("change", renderAgentReleases);
  $("#agentUpdateStatusFilter").addEventListener("change", renderAgentUpdates);
  $("#agentUpdateForm").addEventListener("submit", (event) => { event.preventDefault(); if (event.currentTarget.reportValidity()) deployAgentRelease(); });
  $("#agentUpdateAgent").addEventListener("change", syncAgentUpdateSelection);
  for (const dialog of [$("#agentUpdateDialog"), $("#agentBatchUpdateDialog")]) {
    dialog.addEventListener("close", () => {
      if (!dialog.open) dialog.querySelector("form").updateView = null;
    });
  }
  $("#openAgentBatchUpdateButton").addEventListener("click", openAgentBatchUpdateDialog);
  $("#agentBatchUpdateRelease").addEventListener("change", renderAgentBatchUpdateAgents);
  $("#agentBatchUpdateForm").addEventListener("submit", (event) => { event.preventDefault(); if (event.currentTarget.reportValidity()) deployAgentReleaseBatch(); });
  $("#openFlightBatchApplyButton").addEventListener("click", openFlightBatchApplyDialog);
  $("#flightBatchApplySheet").addEventListener("change", renderFlightBatchApplyAgents);
  $("#flightBatchApplyForm").addEventListener("submit", (event) => { event.preventDefault(); if (event.currentTarget.reportValidity()) applyFlightSheetBatch(); });
  $("#openMiningStopBatchButton").addEventListener("click", () => openMiningControlBatchDialog("stop_mining"));
  $("#openMiningRestartBatchButton").addEventListener("click", () => openMiningControlBatchDialog("restart_mining"));
  $("#openControllerNodeBatchButton").addEventListener("click", openControllerNodeBatchDialog);
  $("#miningControlBatchForm").addEventListener("submit", (event) => { event.preventDefault(); if (event.currentTarget.reportValidity()) submitMiningControlBatch(); });
  $("#flightForm").addEventListener("submit", (event) => {
    event.preventDefault();
    if (flightMinerConfigIsOpen()) {
      if (!validateActiveFlightMinerConfig(event.currentTarget)) return;
      closeFlightMinerConfig();
      return;
    }
    if (validateFlightFormForSave(event.currentTarget)) saveFlightSheet();
  });
  $$('[data-flight-configure]').forEach((button) => button.addEventListener("click", () => openFlightMinerConfig(button.dataset.flightConfigure)));
  $$('[data-flight-config-close]').forEach((button) => button.addEventListener("click", () => {
    if (button.closest(".flight-miner-config-actions")
        && !validateActiveFlightMinerConfig($("#flightForm"))) return;
    closeFlightMinerConfig();
  }));
  $$('[data-flight-config-reset]').forEach((button) => button.addEventListener("click", resetActiveFlightMinerConfig));
  $("#flightForm").addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !flightMinerConfigIsOpen()) return;
    event.preventDefault();
    event.stopPropagation();
    closeFlightMinerConfig();
  });
  $("#migrateFlightButton").addEventListener("click", beginFlightMigrationCopy);
  $("#flightDialog").addEventListener("close", () => {
    // A queued close from the last save must not turn a reopened edit into a new sheet.
    if ($("#flightDialog").open) return;
    closeFlightMinerConfig({ restoreFocus: false });
    state.editingFlightSheetId = null;
    state.flightMigrationSourceId = null;
    state.flightHistoricalReadOnly = false;
  });
  $("#flightDialog").addEventListener("cancel", (event) => {
    if (!flightMinerConfigIsOpen()) return;
    event.preventDefault();
    closeFlightMinerConfig();
  });
  $("#deviceGpuOcForm").addEventListener("submit", (event) => { event.preventDefault(); if (event.currentTarget.reportValidity()) applyDeviceGpuOc(); });
  $("#deleteDeviceGpuOcButton").addEventListener("click", deleteDeviceGpuOc);
  $("#deviceGpuOcDialog").addEventListener("close", (event) => { if (!event.currentTarget.open) state.deviceGpuOcTarget = null; });
  $$("[data-device-gpu-batch-reset]").forEach((input) => input.addEventListener("change", syncDeviceGpuOcBatchSelection));
  $("#deviceGpuOcBatchForm").addEventListener("submit", (event) => { event.preventDefault(); if (event.currentTarget.reportValidity()) applyDeviceGpuOcBatch(); });
  $("#clearDeviceGpuOcBatchButton").addEventListener("click", clearDeviceGpuOcBatch);
  $("#deviceGpuOcBatchDialog").addEventListener("close", (event) => { if (!event.currentTarget.open) state.deviceGpuOcBatchTarget = null; });
  $("#deployForm").addEventListener("submit", (event) => { event.preventDefault(); if (event.currentTarget.reportValidity()) submitDeploy(); });
  $("#deploySelect").addEventListener("change", () => {
    $("#deployError").textContent = "";
    syncDeploySelection();
  });
  $("#addWalletButton").addEventListener("click", () => openWalletDialog());
  $("#addPoolButton").addEventListener("click", () => openPoolDialog());
  $("#addMinerPackageButton").addEventListener("click", openMinerPackageDialog);
  $("#addAgentReleaseButton").addEventListener("click", openAgentReleaseDialog);
  $$('input[name="minerPackageSource"]').forEach((radio) => radio.addEventListener("change", () => syncMinerPackageSource(radio.value)));
  $("#minerPackageManagedType").addEventListener("change", () => syncMinerPackageClassification());
  $("#minerPackageManagedOsFamily").addEventListener("change", () => syncMinerPackageClassification());
  $("#minerPackageDualPlatform").addEventListener("change", () => syncMinerPackageClassification({ syncArchive: false }));
  $("#minerPackageFile").addEventListener("change", (event) => {
    if ($("#minerPackageManagedType").value) {
      syncMinerPackageClassification();
      return;
    }
    const filename = event.currentTarget.files[0]?.name.toLowerCase() || "";
    if (filename.endsWith(".zip")) $("#minerPackageArchiveType").value = "zip";
    if (filename.endsWith(".tar.gz") || filename.endsWith(".tgz")) $("#minerPackageArchiveType").value = "tar.gz";
  });
  $("#addFlightButton").addEventListener("click", openFlightDialog);
  $("#flightMinerType").addEventListener("change", (event) => {
    const select = event.currentTarget;
    const previous = select.dataset.currentProfile || "";
    const presetFor = profile => profile.startsWith("imported-") ? importedByProfile(profile)?.launch.preset : profile;
    const kind = presetFor(select.value);
    if (previous.startsWith("imported-") || select.value.startsWith("imported-")) {
      const fields = managedLegElements("flight");
      let carried = {};
      if (kind && kind === presetFor(previous)) {
        try { carried = readPresetOptions(fields, kind); }
        catch (error) {
          select.value = previous;
          openFlightMinerConfig("flight");
          toast(error.message);
          return;
        }
      }
      // Changing the primary must not carry a hidden second miner or GPU split.
      setSecondaryEnabled(false);
      resetScriptSecondary();
      if (["srbminer","xmrig"].includes(kind) && kind === presetFor(previous) && !select.value.startsWith("imported-") && !("keepalive" in carried)) carried.keepalive = false;
      if (!select.value.startsWith("imported-") && carried.pearl_k1) {
        carried.extra_args = [carried.extra_args, "--pearl-k1"].filter(Boolean).join(" ");
        delete carried.pearl_k1;
      }
      setManagedExtra("flight", carried, kind && kind === presetFor(previous));
      if ($("#flightPoolPassword").disabled && kind !== "pearlminer") $("#flightPoolPassword").value = "x";
    } else {
      setManagedExtra("flight");
    }
    const pool = $("#flightPool");
    if (kind === "pearlminer" && !select.value.startsWith("imported-")) {
      if (!pearlMinerPoolUrlSupported(pool.value)) pool.value = "";
    } else if (kind !== "pearlminer" && pool.value.trim().startsWith("pearl://")) {
      pool.value = "";
    }
    syncManagedLeg("flight", { resetVersion: true });
    if ($("#flightSecondaryEnabled").checked) syncSecondaryMode({ preserveAlgorithm: true });
  });
  for (const prefix of ["flight", "flightSecondary"]) {
    for (const suffix of ["Pool", "PoolPassword"]) $(`#${prefix}${suffix}`).addEventListener("input", (event) => {
      if (suffix === "PoolPassword") event.target.dataset.dirty = "true";
      syncManagedProtocolUI(prefix);
    });
    adapterOptionContainer(prefix)?.addEventListener("input", () => { preserveRenderedAdapterOptionValues(prefix); syncManagedProtocolUI(prefix); });
    adapterOptionContainer(prefix)?.addEventListener("change", (event) => {
      preserveRenderedAdapterOptionValues(prefix);
      if (event.target.dataset.adapterOption === "quic_wallet_mode" && event.target.value === "token") {
        const password = $(`#${prefix}PoolPassword`);
        if (password && password.dataset.dirty !== "true" && password.value === "x") password.value = "";
      }
      if (event.target.dataset.adapterOption === "resource_kind") {
        syncManagedExecutionMode(prefix); syncNativeMinerFields(prefix); syncFlightGpuOcVisibility();
        if ($("#flightMinerType").value.startsWith("imported-")) syncScriptGpuSplit();
      }
      syncManagedProtocolUI(prefix);
    });
  }
  for (const prefix of ["flight","flightSecondary"]) {
    $(`#${prefix}ExtraArgs`).addEventListener("input", () => onFlightCliInput(prefix));
    $(`#${prefix}CliGuide`).addEventListener("click", event => {
      const button = event.target.closest("button[data-cli-flag]");
      if (button) selectFlightCliExample(prefix, button.dataset.cliFlag);
    });
    $(`#${prefix}CudaVariant`).addEventListener("change", () => {
      validateFlightCli(prefix);
      renderManagedVersionCompatibility(prefix);
      if ($("#flightSecondaryEnabled").checked) renderManagedVersionCompatibility(prefix === "flight" ? "flightSecondary" : "flight");
    });
  }
  $("#flightMinerVersion").addEventListener("change", () => {
    syncManagedLeg("flight", { preserveAlgorithm: true });
    renderManagedVersionCompatibility("flight");
    if ($("#flightMinerType").value.startsWith("imported-") && $("#flightSecondaryEnabled").checked) {
      syncSecondaryMode({ preserveAlgorithm:true });
    } else syncSecondaryMinerVersion();
  });
  $("#flightSecondaryMinerVersion").addEventListener("change", () => {
    syncManagedLeg("flightSecondary", { preserveAlgorithm: true });
    renderManagedVersionCompatibility("flightSecondary");
    if ($("#flightMinerType").value.startsWith("imported-")) renderManagedVersionCompatibility("flight");
  });
  $("#flightExecutionMode").addEventListener("change", () => syncManagedLeg("flight", { preserveAlgorithm: true }));
  $("#flightSecondaryExecutionMode").addEventListener("change", () => syncManagedLeg("flightSecondary", { preserveAlgorithm: true }));
  $("#flightSecondaryMinerType").addEventListener("change", (event) => {
    const select = event.currentTarget;
    if (select.dataset.currentProfile?.startsWith("imported-") || select.value.startsWith("imported-")) {
      setManagedExtra("flightSecondary");
      $("#flightSecondaryPool").value = "";
      $("#flightSecondaryPoolPassword").value = "x";
      $("#flightSecondarySavedPool").value = "";
      delete $("#flightSecondaryPoolPassword").dataset.dirty;
    } else setManagedExtra("flightSecondary");
    const pool = $("#flightSecondaryPool");
    if (event.currentTarget.value === "pearlminer") {
      if (!pearlMinerPoolUrlSupported(pool.value)) pool.value = "";
    } else if (pool.value.trim().startsWith("pearl://")) {
      pool.value = "";
    }
    syncManagedLeg("flightSecondary", { resetVersion: true });
    if ($("#flightMinerType").value.startsWith("imported-")) renderManagedVersionCompatibility("flight");
  });
  $("#flightWallet").addEventListener("change", () => syncManagedLeg("flight"));
  $("#flightSecondaryWallet").addEventListener("change", () => syncManagedLeg("flightSecondary"));
  $("#flightSavedPool").addEventListener("change", () => applySavedPoolToFlight("flight"));
  $("#flightSecondarySavedPool").addEventListener("change", () => applySavedPoolToFlight("flightSecondary"));
  for (const selector of ["#flightPool", "#flightPoolPassword"]) {
    $(selector).addEventListener("input", () => { $("#flightSavedPool").value = ""; });
  }
  for (const selector of ["#flightSecondaryPool", "#flightSecondaryPoolPassword"]) {
    $(selector).addEventListener("input", () => { $("#flightSecondarySavedPool").value = ""; });
  }
  $("#flightGpuBackend").addEventListener("change", () => syncManagedLeg("flight", { preserveAlgorithm: true }));
  $("#flightSecondaryGpuBackend").addEventListener("change", () => syncManagedLeg("flightSecondary", { preserveAlgorithm: true }));
  $("#flightAlgorithm").addEventListener("change", () => {
    if ($("#flightMinerType").value.startsWith("imported-")) {
      syncManagedLeg("flight", {preserveAlgorithm:true});
      if ($("#flightSecondaryEnabled").checked) syncSecondaryMode({preserveAlgorithm:true});
      return;
    }
    syncManagedExecutionMode("flight");
    syncNativeMinerFields("flight");
    renderManagedVersionCompatibility("flight");
    syncFlightGpuOcVisibility();
    syncManagedProtocolUI("flight");
  });
  $("#flightSecondaryAlgorithm").addEventListener("change", () => {
    if ($("#flightSecondaryMinerType").value.startsWith("imported-")) {
      syncManagedLeg("flightSecondary", { preserveAlgorithm:true });
      renderManagedVersionCompatibility("flight");
      return;
    }
    syncManagedExecutionMode("flightSecondary");
    syncNativeMinerFields("flightSecondary");
    renderManagedVersionCompatibility("flightSecondary");
    syncFlightGpuOcVisibility();
    syncManagedProtocolUI("flightSecondary");
    if ($("#flightMinerType").value.startsWith("imported-")) syncScriptGpuSplit();
  });
  $("#flightDeviceIndices").addEventListener("input", updateFlightGpuOcIndexHints);
  $("#flightSecondaryDeviceIndices").addEventListener("input", updateFlightGpuOcIndexHints);
  $("#addFlightGpuOcRowButton").addEventListener("click", () => addFlightGpuOcRow());
  $("#flightSecondaryEnabled").addEventListener("change", (event) => {
    setSecondaryEnabled(event.currentTarget.checked);
    if ($("#flightMinerType").value.startsWith("imported-")) resetScriptSecondary();
    if (event.currentTarget.checked) syncSecondaryMode({ resetVersion: true });
    else syncSecondaryMode();
    populateSavedPoolSelectors();
  });
  $("#flightSecondaryMode").addEventListener("change", () => {
    const script = $("#flightMinerType").value.startsWith("imported-");
    syncSecondaryMode(script ? { preserveAlgorithm:true } : { resetVersion:true });
    populateSavedPoolSelectors();
  });
  $("#workloadRangeForm").addEventListener("submit", (event) => {
    event.preventDefault();
    if (event.currentTarget.reportValidity()) refreshWorkloadSummary();
  });
  $$('[data-workload-preset]').forEach((button) => button.addEventListener("click", () => {
    setWorkloadPreset(Number(button.dataset.workloadPreset), true);
  }));
  for (const selector of ["#workloadFrom", "#workloadTo"]) {
    $(selector).addEventListener("input", () => {
      state.workloadFollowSettlement = false;
      $$('[data-workload-preset]').forEach((button) => button.classList.remove("active"));
    });
  }
  $$('[data-workload-coin-mode]').forEach((button) => button.addEventListener("click", () => setWorkloadCoinMode(button.dataset.workloadCoinMode)));
  $("#workloadOwnerAdd")?.addEventListener("click", () => beginWorkloadOwnerEdit());
  $("#workloadOwnerName")?.addEventListener("input", (event) => { if (state.workloadOwnerDraft) state.workloadOwnerDraft.name = event.target.value; });
  $("#workloadOwnerForm")?.addEventListener("submit", (event) => { event.preventDefault(); saveWorkloadOwner(); });
  $("#workloadOwnerCancel")?.addEventListener("click", cancelWorkloadOwnerEdit);
  $("#workloadOwnerReload")?.addEventListener("click", reloadSavedWorkloadOwners);
  $("#workloadOwnerImport")?.addEventListener("click", importLegacyWorkloadOwners);
  $("#workloadRevenueTotal").addEventListener("input", rememberWorkloadRevenueTotal);
  $("#workloadSettlementNote").addEventListener("input", () => {
    state.settlementNoteDirty = true;
    state.settlementNoteError = "";
    state.settlementNoteNotice = "";
    renderWorkloadSettlementNote();
  });
  $("#workloadSettlementUseAsStart").addEventListener("click", useSavedSettlementAsWorkloadStart);
  $("#workloadSettlementNoteForm").addEventListener("submit", (event) => {
    event.preventDefault();
    if (event.currentTarget.reportValidity()) saveWorkloadSettlementNote();
  });
  setWorkloadPreset(24, false, true);
  $("#deviceSearch").addEventListener("input", renderDevices);
  $("#resetFleetFilters").addEventListener("click", () => {
    $("#deviceSearch").value = "";
    state.filter = "all";
    renderDevices();
    $("#deviceSearch").focus({preventScroll:true});
  });
  $("#fleetLayout").addEventListener("click", event => {
    const full = $("#devicesPage").classList.toggle("fleet-full");
    const label = full ? "卡片" : "表格";
    event.currentTarget.querySelector("span").textContent = label;
    event.currentTarget.setAttribute("aria-label", `切换到${label}视图`);
    event.currentTarget.querySelector("path").setAttribute("d", full ? "M2 10h16M5 6.5h4M5 13.5h4" : "M2 8h16M2 12.5h16M8 8v9");
  });
  $("#fleetBatch").addEventListener("click", event => {
    const open = $("#devicesPage").classList.toggle("fleet-batch-open");
    event.currentTarget.setAttribute("aria-expanded", String(open));
  });
  $("#deviceTableBody").addEventListener("click", event => {
    const more = event.target.closest(".fleet-card-more");
    if (!more) return;
    const open = more.getAttribute("aria-expanded") !== "true";
    expandedFleetId = open ? more.closest("tr").dataset.agentId : null;
    $$(".fleet-card-more[aria-expanded=true]").forEach(button => button.setAttribute("aria-expanded", "false"));
    more.setAttribute("aria-expanded", String(open));
  });
  $("#clearConfigurationRefreshBadgesButton").addEventListener("click", dismissAllConfigurationRefreshes);
  $$(".filter-tab[data-filter]").forEach((button) => button.addEventListener("click", () => {
    state.filter = button.dataset.filter;
    renderDevices();
  }));
  $("#backdrop").addEventListener("click", closeDrawer);
  $("#drawerNetworkVisibility").addEventListener("click", () => {
    if (state.deviceDetailTab !== "overview" || !state.selectedAgent || !$("#deviceDrawer").classList.contains("open")) return;
    setDrawerNetworkVisibility(state.drawerNetworkAgentId !== state.selectedAgent.id);
  });
  $("[data-close-drawer]").addEventListener("click", closeDrawer);
  $("#copyTokenButton").addEventListener("click", copyToken);
  $("#addUserButton").addEventListener("click", () => {
    resetResourceEditor($("#createUserButton"));
    $("#userForm").reset();
    $("#newUsername").value = "";
    $("#newPassword").value = "";
    $("#newRole").value = "viewer";
    $("#userError").textContent = "";
    $("#userDialog").showModal();
  });
  $("#userDialog").addEventListener("close", () => {
    if ($("#userDialog").open) return;
    $("#newPassword").value = "";
    $("#newRole").value = "viewer";
  });
  $("#changePasswordButton").addEventListener("click", openPasswordChange);
  $("#passwordChangeForm").addEventListener("submit", changeOwnPassword);
  $("#passwordChangeDialog").addEventListener("cancel", (event) => {
    if (state.passwordChangeRequest) event.preventDefault();
  });
  $("#passwordChangeDialog").addEventListener("close", () => {
    if (!$("#passwordChangeDialog").open) clearPasswordChangeForm();
  });
  $("#openSetupButton").addEventListener("click", openSetupWizard);
  $("#setupPasswordButton").addEventListener("click", openPasswordChange);
  $("#setupEnrollmentButton").addEventListener("click", openEnroll);
  $$("[data-setup-later]").forEach((button) => button.addEventListener("click", () => updateSetupState("later")));
  $$("[data-setup-step]").forEach((button) => button.addEventListener("click", () => updateSetupState("step", button.dataset.setupStep)));
  $$("[data-setup-page]").forEach((button) => button.addEventListener("click", () => openSetupPage(button.dataset.setupPage)));
  $("#setupPreviousButton").addEventListener("click", () => updateSetupState("step", state.setupState?.step === "configuration" ? "device" : "password"));
  $("#setupNextButton").addEventListener("click", () => updateSetupState(state.setupState?.step === "configuration" ? "complete" : "skip"));
  $("#setupDialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    if (!state.setupLoading && !state.setupSaving) void updateSetupState("later");
  });
  document.addEventListener("keydown", (event) => {
    // Native dialogs own Escape. Closing an editor must leave the drawer underneath intact.
    if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing && state.selectedAgent
        && !$("dialog[open]") && !state.controllerNodeView?.dialog.open) closeDrawer();
  });
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(updateLiveMinerLogPosition).observe($("#liveMinerLogOutput"));
    new ResizeObserver(() => {
      if (state.deviceDetailTab === "overview" && state.selectedAgent?.id === state.selectedAgentTelemetryId) {
        drawTelemetry(state.selectedAgentTelemetry);
      }
    }).observe($("#drawerContent"));
  }
}

async function boot() {
  bindEvents();
  const refreshVisibleApp = () => {
    if (document.hidden || $("#appView").classList.contains("hidden")) return;
    if (state.selectedAgent?.oc_manager) expireOcReadings(state.selectedAgent);
    if (!state.refreshing && !state.nextRefresh) refreshAll(true);
    const agent = state.selectedAgent;
    if (agent && $("#deviceDrawer")?.classList.contains("open") && state.deviceDetailTab === "logs") {
      loadDeviceActivity(agent.id, { force: true });
    }
  };
  setInterval(refreshVisibleApp, 10000);
  document.addEventListener("visibilitychange", refreshVisibleApp);
  if (!state.token) { loginView(true); return; }
  const token = state.token;
  const epoch = state.authEpoch;
  try {
    await enterApp();
  } catch {
    if (token === state.token && epoch === state.authEpoch) window.rigpilotRecovery?.();
  }
}

if (document.documentElement?.dataset?.consoleMounted !== "1") {
  document.addEventListener("DOMContentLoaded", boot);
}

function installConsoleViews() {
  installGateSpot();

// Resource pages keep their existing tables, permissions, event handlers and edit dialogs.
(() => {
  const icons = {
    coin: '<circle cx="10" cy="13" r="7"/><path d="M7 5a7 7 0 0 1 13 6M10 10v6m-2-3h4"/>',
    miner: '<rect x="5" y="5" width="14" height="14" rx="3"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3"/>',
    wallet: '<path d="M20 9V7a2 2 0 0 0-2-2H6a3 3 0 0 0-3 3v10a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-2"/><path d="M3 8h17m1 3h-5a2.5 2.5 0 0 0 0 5h5z"/>',
    pool: '<ellipse cx="12" cy="5.5" rx="8" ry="3.5"/><path d="M4 5.5v13c0 4.5 16 4.5 16 0v-13M4 12c0 4.5 16 4.5 16 0"/>',
    devices: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v4m-4 0h8"/>',
    flight: '<path d="m3 10 18-7-7 18-3-8zM11 13 21 3"/>',
    edit: '<path d="m15 5 4 4M4 20l4-1L21 6l-4-4L4 15zM12 20h8"/>',
    remove: '<path d="M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7"/>',
    search: '<circle cx="10" cy="10" r="6.7"/><path d="m15 15 6 6"/>',
    copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1h1"/>',
    archive: '<path d="m3 7 9-5 9 5v10l-9 5-9-5V7Zm0 0 9 5 9-5m-9 5v10M8 4.2l9 5"/>',
    lock: '<rect x="5" y="10" width="14" height="11" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/>',
    user: '<circle cx="9" cy="8" r="4"/><path d="M2 20v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2m3-13v6m-3-3h6"/>',
    setup: '<path d="M3 5c4-1 6-1 9 1 3-2 5-2 9-1v14c-4-1-6-1-9 1-3-2-5-2-9-1zM12 6v14"/>',
    action: '<path d="M14 2 4 14h7l-1 8 10-12h-7Z"/>',
  };
  function icon(id) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    el.setAttribute("viewBox","0 0 24 24");
    el.setAttribute("aria-hidden","true");
    el.classList.add("library-vector");
    el.innerHTML = icons[id];
    return el;
  }
  const make = (tag, cls, text = "") => Object.assign(document.createElement(tag), {className:cls, textContent:text});
  for (const [id, symbol] of Object.entries({
    wallet:"wallet", pool:"pool", user:"user", passwordChange:"lock", enroll:"devices",
    minerPackage:"archive", setup:"setup", action:"action", deploy:"flight",
    flightBatchApply:"flight", miningControlBatch:"miner", deviceGpuOcBatch:"miner",
  })) {
    const title = document.querySelector("#" + id + "Dialog .modal-head > div:first-child");
    if (!title || title.querySelector(".dialog-emblem")) continue;
    const mark = make("span", "dialog-emblem");
    mark.append(icon(symbol));
    title.prepend(mark);
  }

  function decorateResource(row, kind) {
    const first = row.cells[0];
    if (!first || first.querySelector(".resource-emblem")) return;
    const symbol = {wallets:"wallet",pools:"pool",miners:"archive"}[kind];
    const name = make("div","resource-name");
    const emblem = make("span","resource-emblem");
    emblem.append(icon(symbol));
    const lines = make("div","resource-lines");
    lines.append(...first.childNodes);
    name.append(emblem, lines);
    first.append(name);
    if (kind === "miners") return;
    const address = row.cells[2]?.querySelector(".address-cell");
    if (address?.textContent) {
      const cluster = make("div","resource-address");
      const copy = make("button","address-copy");
      const caption = kind === "wallets" ? "复制钱包公开地址" : "复制矿池地址";
      copy.type = "button";
      copy.title = caption;
      copy.setAttribute("aria-label", caption + " · " + (lines.querySelector("strong")?.textContent || ""));
      copy.append(icon("copy"));
      copy.addEventListener("click", async () => {
        const epoch = state.authEpoch;
        try {
          await navigator.clipboard.writeText(address.textContent);
          if (epoch === state.authEpoch) toast("地址已复制");
        } catch {
          if (epoch === state.authEpoch) toast("无法访问剪贴板，请选中地址手动复制","error");
        }
      });
      address.before(cluster);
      cluster.append(address,copy);
    }
    row.querySelectorAll(".table-row-actions button").forEach(button => {
      button.prepend(icon(button.classList.contains("danger-text") ? "remove" : "edit"));
    });
  }
  function decorateFlight(row, sheet) {
    const count = row.querySelector(".flight-device-count");
    row.classList.toggle("no-allocation", count?.textContent === "0");
    const title = row.querySelector(".flight-card-title");
    const emblem = make("span", "sheet-emblem");
    emblem.append(icon("flight"));
    title.prepend(emblem);
    if (row.classList.contains('has-secondary')) {
      const label = sheet?.miner_type === "imported" ? (sheet.secondary_mode === "independent" ? "独立双挖" : "同进程双挖") : "双挖";
      title.append(make("span","sheet-dual",label));
    }
    if (sheet?.miner_type === "imported") {
      const adapter = importedByProfile(sheet.miner_profile);
      title.append(make("span","sheet-script",sheet.script_retired ? "旧适配已停用" : adapter ? scriptVersionText(adapter) : "脚本不可用"));
    }
    for (const kind of ["coin","miner","wallet","pool","devices"]) {
      const td = row.querySelector(".flight-card-" + kind);
      const header = make("div","sheet-field");
      header.append(icon(kind),td.dataset.label);
      td.prepend(header);
    }
    for (const btn of row.querySelectorAll(".flight-card-actions button")) {
      btn.prepend(icon(btn.hasAttribute("data-edit-flight") ? "edit" : "remove"));
    }
    const legs = [sheet, sheet?.secondary];
    row.querySelectorAll(".flight-card-coin .flight-card-leg-row strong").forEach((coin,i) => {
      const algo = legs[i]?.algorithm;
      if (algo && typeof algo === "string" && algo.toLowerCase() !== coin.textContent.toLowerCase()) {
        const stack = make("div","sheet-currency");
        coin.replaceWith(stack);
        stack.append(coin,make("small","sheet-algorithm",algo));
        stack.title = coin.textContent + " · " + algo;
      }
    });
    row.querySelectorAll(".flight-card-wallet-copy code").forEach(code => {
      const address = code.textContent.trim();
      if (address.length < 32) return;
      code.title = address;
      code.setAttribute("aria-label",address);
      code.textContent = address.slice(0,15) + "…" + address.slice(-8);
    });
    row.querySelectorAll(".flight-card-miner code").forEach((code,index) => {
      const leg=legs[index];
      const imported=leg?.miner_type==="imported";
      const script=imported && !leg.script_retired ? importedByProfile(leg.miner_profile) : null;
      const builtIn=leg && !imported ? managedMinerDefinition(leg.miner_type) : null;
      const name=script?.name || builtIn?.name;
      if (name && leg.miner_version) {
        const copy=make("div","sheet-software");
        copy.title=code.textContent;
        const details=make("small","sheet-release",leg.miner_version);
        const label=leg.prerelease || leg.origin==="local" || leg.script_origin==="local" ? "测试" :
          script?.label || leg.version_label || managedChannel(managedVersionEntry(leg.miner_type,leg.miner_version));
        if (label==="官方" || label==="测试") {
          const badge=make("span","release-origin",label);
          badge.dataset.channel=label==="官方"?"official":"test";
          details.append(badge);
        }
        copy.append(make("strong","",name),details);
        code.replaceWith(copy);
        return;
      }
      const parts = code.textContent.match(/^(.+?)\s+(v?\d+(?:\.\d+){1,4}(?:-\w+)?)$/);
      if (!parts) return;
      const copy = make("div","sheet-software");
      copy.title = code.textContent;
      copy.append(make("strong","",parts[1]),make("small","",parts[2]));
      code.replaceWith(copy);
    });
    row.querySelectorAll(".flight-card-pool code").forEach(code => {
      const parts = code.textContent.match(/^([a-zA-Z+0-9.-]+:\/\/)(.+)$/);
      if (!parts) return;
      const copy = make("div","sheet-endpoint");
      copy.title = code.textContent;
      copy.append(make("code","",parts[2]),make("small","",parts[1].slice(0,-3).toUpperCase()));
      code.replaceWith(copy);
    });
  }
  const tables = [
    ["wallets", "walletTableBody", "钱包、币种或地址", "个钱包"],
    ["pools", "poolTableBody", "矿池、币种或地址", "个矿池"],
    ["miners", "minerPackageTableBody", "软件、平台或版本", "个软件包"],
    ["flights", "flightTableBody", "飞行表、钱包或矿池", "份飞行表"],
  ];
  for (const [kind, bodyId, placeholder, noun] of tables) {
    const body = document.getElementById(bodyId);
    const container = body.closest(".resource-panel");
    const top = container.querySelector(".resource-head");
    const wrap = body.closest(".table-wrap");
    const label = make("label", "library-query");
    const search = make("input","library-search");
    search.type = "search";
    search.autocomplete = "off";
    search.placeholder = "搜索" + placeholder;
    search.setAttribute("aria-label",search.placeholder);
    search.setAttribute("aria-controls",bodyId);
    label.append(icon("search"),search);
    top.insertBefore(label,top.lastElementChild);
    const total = make("span","library-size");
    top.querySelector("h2").append(total);
    const footer = make("footer","library-stats");
    const result = make("span","library-result");
    result.setAttribute("role","status");
    const scope = make("span","library-scope");
    footer.append(result,scope);
    container.append(footer);
    const missing = make("div","library-no-match hidden");
    const clear = make("button","text-button","清空搜索");
    clear.type = "button";
    missing.append(icon("search"),"没有匹配的记录",clear);
    wrap.append(missing);
    let items = [];
    const filter = () => {
      const query = search.value.trim().toLowerCase();
      let shown = 0;
      for (const item of items) {
        const hide = !!query && !item.text.includes(query);
        item.row.classList.toggle("hidden",hide);
        if (!hide) shown++;
      }
      if (kind === "miners") {
        const matches = new Set();
        items.forEach(({row}, index) => {
          if (!row.classList.contains("hidden")) {
            for (const record of state.minerPackages[index]?.script_bindings || []) matches.add(record.script_key);
          }
        });
        const library = document.getElementById("minerScriptLibrary");
        const cards = Array.from(library.querySelectorAll(".script-item"));
        for (const card of cards) card.hidden = !!query && !matches.has(card.dataset.scriptKey) && !card.textContent.toLowerCase().includes(query);
        library.hidden = !!query && cards.every(card => card.hidden);
      }
      const n = items.length;
      total.textContent = String(n);
      const noMatch = !!n && shown === 0;
      missing.classList.toggle("hidden",!noMatch);
      body.closest("table").classList.toggle("library-no-hits",noMatch);
      wrap.style.setProperty("--record-count", String(shown));
      wrap.classList.toggle("library-sparse",shown < 3);
      result.textContent = query ? "显示 " + shown + " / " + n + " " + noun : "共 " + n + " " + noun;
      scope.textContent = "";
      if (!n || query) return;
      const distinct = new Set();
      if (kind === "flights") {
        const used = items.filter(x=>!x.row.classList.contains("no-allocation")).length;
        scope.textContent = "已使用 " + used + " 份　·　未使用 " + (n-used) + " 份";
      } else if (kind === "miners") {
        const packages=state.minerPackages || [];
        const linux=packages.filter(p=>(p.script_bindings?.[0]?.platform || p.managed_os_family)==="linux").length;
        const windows=packages.filter(p=>(p.script_bindings?.[0]?.platform || p.managed_os_family)==="windows").length;
        if (linux+windows) scope.textContent = "Linux " + linux + "　·　Windows " + windows + (linux+windows<n ? "　·　其他 " + (n-linux-windows) : "");
      } else {
        for (const item of items) {
          const coin = item.row.cells[1]?.textContent.trim().toUpperCase();
          if (coin && coin !== "—") distinct.add(coin);
        }
        if (distinct.size) scope.textContent= "涵盖 " + distinct.size + " 个币种";
      }
    };
    const refresh = () => {
      items = Array.from(body.rows,(row,i) => {
        if (kind === "flights") {
          if (!row.querySelector(".sheet-emblem")) decorateFlight(row,state.flightSheets[i]);
        } else decorateResource(row,kind);
        const text = Array.from(row.cells).slice(0,-1).map(c=>c.textContent).concat(
          Array.from(row.querySelectorAll("[title]:not(button)"),node=>node.title)).join(" ").toLowerCase();
        return {row,text};
      });
      filter();
    };
    const applySearch = () => { filter(); wrap.scrollTop = 0; };
    search.addEventListener("input", applySearch);
    clear.addEventListener("click", () => { search.value = ""; applySearch(); search.focus(); });
    new MutationObserver(refresh).observe(body,{childList:true});
    refresh();
  }
})();



// Dashboard view only. Switch time ranges without fetching or changing the device history.
;(() => {
  const dashboard = document.getElementById("dashboardPage");
  if (!dashboard) return;
  const panel = dashboard.querySelector(".hashrate-history-panel");
  const chart = panel.querySelector("#hashrateHistoryChart");
  const meta = panel.querySelector("#hashrateHistoryMeta");
  const plot = document.createElement("div");
  plot.className = "overview-analytics";
  panel.before(plot);
  plot.append(panel);
  const headingIcon = path => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
  panel.querySelector("h2").innerHTML = headingIcon("M3 4v16h18M6.5 14l4.5-5 3.5 3 6-7") + "算力趋势";
  meta.before(Object.assign(document.createElement("div"), { className: "overview-periods" }));
  const periods = panel.querySelector(".overview-periods");
  periods.setAttribute("role", "group");
  periods.setAttribute("aria-label", "算力趋势时间范围");
  periods.innerHTML = [1, 6, 24].map(hours =>
    `<button type="button" data-window-hours="${hours}" aria-pressed="${hours === 24}">${hours} 小时</button>`).join("");
  periods.before(meta);
  plot.insertAdjacentHTML("beforeend", `<section class="panel overview-compare">
    <div class="panel-head"><h2>${headingIcon("M4 20v-8h3v8zm6.5 0V4h3v16zm6.5 0V9h3v11z")}设备对比</h2>
      <div class="overview-periods" role="group" aria-label="按设备指标排序">
        <button type="button" data-compare-mode="efficiency" aria-pressed="true">能效</button>
        <button type="button" data-compare-mode="power" aria-pressed="false">功耗</button>
      </div>
    </div>
    <div class="overview-ranking-note"><span></span><select aria-label="对比币种与算法" hidden></select><small></small></div>
    <ol class="overview-ranking"></ol>
    <p class="overview-ranking-empty" hidden></p>
  </section>`);
  const rankPanel = plot.querySelector(".overview-compare");
  const category = rankPanel.querySelector("select");
  const note = rankPanel.querySelector(".overview-ranking-note span");
  const count = rankPanel.querySelector(".overview-ranking-note small");
  const list = rankPanel.querySelector("ol");
  const empty = rankPanel.querySelector("p");
  const esc = escapeHtml;
  let hours = 24;
  let mode = "efficiency";
  let groupKey = "";

  // Use the complete value as accessible text, even when only the unit is secondary.
  function splitValue(element) {
    const parts = element?.textContent.match(/^([\d,.]+)\s+([^\s]+)$/u);
    if (!parts || element.querySelector("small")) return;
    element.replaceChildren(parts[1], " ", Object.assign(document.createElement("small"), {textContent:parts[2]}));
  }

  const rankChevron = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>';
  function paintRanking(rows, max) {
    const existing = new Map(Array.from(list.children, el => [el.firstElementChild.dataset.rankAgent, el]));
    for (const [index, row] of rows.slice(0,5).entries()) {
      const key = String(row.id);
      let item = existing.get(key);
      existing.delete(key);
      if (!item) {
        item = document.createElement("li");
        item.innerHTML = '<button type="button"><small></small><span></span><i aria-hidden="true"><b></b></i><strong></strong>' + rankChevron + '</button>';
        item.firstElementChild.dataset.rankAgent = key;
      }
      const button = item.firstElementChild;
      const update = (selector, text) => {
        const node = button.querySelector(selector);
        if (node.textContent !== text) node.textContent = text;
      };
      update("small",String(index+1).padStart(2,"0"));
      update("span",row.name);
      update("strong",row.label);
      button.title = [row.name,row.detail || row.label,"查看设备"].join(" · ");
      button.setAttribute("aria-label","查看设备 " + row.name + "，" + row.label);
      button.querySelector("b").style.width = (row.value / max * 100).toFixed(2) + "%";
      if (list.children[index] !== item) {
        const focused = document.activeElement === button;
        list.insertBefore(item, list.children[index] || null);
        if (focused) button.focus({preventScroll:true});
      }
    }
    for (const item of existing.values()) item.remove();
  }

  list.addEventListener("click", (event) => {
    const item = event.target.closest("[data-rank-agent]");
    if (item) openAgent(item.dataset.rankAgent);
  });


  function enrichSeries(series) {
    const samples = series.filter(item => item && typeof item === "object");
    for (const svg of chart.querySelectorAll("svg[data-series-index]")) {
      const item = samples[Number(svg.dataset.seriesIndex)];
      const points = hashrateHistoryPoints(item);
      if (!points.length) continue;
      const rates = points.map(p => p.value);
      const peak = Math.max(...rates), low = Math.min(...rates);
      const mean = rates.reduce((sum, rate) => sum + rate / rates.length, 0);
      const unit = item.unit || "H/s";
      const last = rates[rates.length - 1];
      const card = svg.closest(".hashrate-series-card");
      const heading = card.querySelector("header");
      const value = heading.querySelector("b");
      const time = new Date(points[points.length - 1].timestamp).toLocaleString("zh-CN", {
        month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", hour12:false
      });
      value.title = "最后采样 " + time;
      splitValue(value);
      value.insertAdjacentHTML("beforebegin", '<span class="overview-last-sample">最后采样</span>');
      if (rates.length > 1 && mean > 0 && Number.isFinite(mean)) {
        const delta = (last - mean) * 100 / mean;
        const rounded = Number(delta.toFixed(1));
        const diff = (rounded > 0 ? "+" : "") + rounded + "%";
        value.insertAdjacentHTML("afterend", `<em class="overview-delta ${rounded > 0 ? "up" : rounded < 0 ? "down" : ""}" title="最后采样相对所选时段采样均值的变化">较均值 ${esc(diff)}</em>`);
        // The existing plot uses 12% headroom. Draw its reference across valid samples only.
        const axis = svg.viewBox.baseVal.height;
        const meanY = axis * (1 - mean / (peak * 1.12));
        for (const line of svg.querySelectorAll("polyline.hashrate-history-line")) {
          const samples = line.points;
          if (samples.numberOfItems < 2) continue;
          const reference = document.createElementNS("http://www.w3.org/2000/svg","line");
          reference.classList.add("overview-mean-line");
          reference.setAttribute("x1", samples.getItem(0).x);
          reference.setAttribute("x2", samples.getItem(samples.numberOfItems - 1).x);
          reference.setAttribute("y1", meanY);
          reference.setAttribute("y2", meanY);
          svg.insertBefore(reference,line);
        }
      }
      card.querySelector(".hashrate-history-axis-label").remove();
      card.insertAdjacentHTML("beforeend", `<div class="overview-range-stats">${[
        ["采样均值",mean],["最低",low],["最高",peak],
      ].map(([name,n]) => `<span>${name}<strong>${esc(formatHashrateAmount(n,unit))}</strong></span>`).join("")}</div>`);
    }
  }

  const originalHistory = renderHashrateHistory;
  renderHashrateHistory = function () {
    const history = state.hashrateHistory;
    if (state.hashrateHistoryError || !Array.isArray(history?.series)) {
      originalHistory();
      return;
    }
    const end = Date.parse(history.to);
    const start = end - hours * 3600000;
    const windowed = hours !== 24 && Number.isFinite(end);
    const series = windowed ? history.series.map(item => ({...item, points:
      (Array.isArray(item?.points) ? item.points : []).filter(point => {
        const timestamp = Date.parse(point?.timestamp);
        return timestamp >= start && timestamp <= end;
      })
    })) : history.series;
    if (windowed) {
      if (series.some(item => hashrateHistoryPoints(item).length)) {
        renderHashrateSeries(chart, {...history, hours, from:new Date(start).toISOString(), series});
      } else {
        chart.innerHTML = `<div class="hashrate-history-state">近 ${hours} 小时暂无有效算力采样</div>`;
      }
    } else {
      originalHistory();
    }
    const seriesCount = chart.querySelectorAll("svg[data-series-index]").length;
    meta.textContent = seriesCount ? `每 ${Number(history.bucket_minutes) || 5} 分钟采样` : "";
    plot.classList.toggle("multi-coin", seriesCount > 1);
    enrichSeries(series);
  };
  periods.addEventListener("click", event => {
    const button = event.target.closest("button[data-window-hours]");
    if (!button) return;
    hours = Number(button.dataset.windowHours);
    for (const item of periods.querySelectorAll("button")) item.setAttribute("aria-pressed", String(item === button));
    renderHashrateHistory();
  });

  // Keep the existing per-board verification contract. Group only by an exact
  // coin and algorithm pair, and never allocate the same board's watts twice.
  function readGroups() {
    const groups = new Map(), power = [];
    for (const agent of state.agents) {
      if (!overviewFreshOnlineAgent(agent)) continue;
      const gpus = agent.metrics?.gpus;
      if (!Array.isArray(gpus) || !gpus.length) continue;
      const info = overviewGpuTelemetry(agent);
      const usable = gpu => gpu && gpu.driver_available !== false &&
        (typeof gpu.power_w === "number" || typeof gpu.power_w === "string" && gpu.power_w.trim() !== "") &&
        Number.isFinite(Number(gpu.power_w)) && Number(gpu.power_w) >= 0;
      if (info.total === gpus.length && info.powerCount === info.total && gpus.every(usable)) {
        power.push({id:agent.id, name:agent.name, value:info.powerW, label:overviewFormatPower(info.powerW)});
      }
      const details = miningHashrateDetails(miningStatusForAgent(agent));
      const rows = deviceTableMiningSnapshot(agent).rows;
      if (rows.length !== details.length || info.total !== gpus.length) continue;
      const local = new Map();
      for (const [i,row] of rows.entries()) {
        const coin = String(row.coin || "").trim().toUpperCase();
        const algorithm = String(row.algorithm || "").trim().toLowerCase();
        if (!coin || coin === "—" || coin === "UNKNOWN" || !algorithm || algorithm === "unknown") continue;
        if (rows.length > 1 && ["aggregate","all","total"].includes(row.sourceRole)) continue;
        const key = JSON.stringify([coin,algorithm]);
        if (local.has(key) || !row.efficiency || !Number.isFinite(row.hashrateHps)) {
          local.set(key,null);
          continue;
        }
        const readings = details[i].gpu_hashrates;
        if (!Array.isArray(readings) || !readings.length) continue;
        const boards = readings.map(r => gpus.find(g => gpuMetricIndex(g) === gpuHashrateReadingIndex(r)));
        if (!boards.every(usable)) continue;
        const watts = boards.reduce((v,g) => v + Number(g.power_w),0);
        const hps = readings.reduce((v,r) => v + hashrateToHps(r.hashrate, r.hashrate_unit || details[i].hashrate_unit || miningStatusForAgent(agent)?.hashrate_unit),0);
        if (!(watts > 0) || !Number.isFinite(hps / watts)) continue;
        local.set(key,{id:agent.id,name:agent.name,value:hps / watts,label:row.efficiency.label,detail:row.efficiency.title});
      }
      for (const [key,reading] of local) {
        if (!reading) continue;
        if (!groups.has(key)) groups.set(key,[]);
        groups.get(key).push(reading);
      }
    }
    return {groups,power};
  }

  function renderComparison() {
    const {groups,power} = readGroups();
    const keys = [...groups.keys()].sort();
    const byPower = mode === "power";
    if (!groups.has(groupKey)) groupKey = keys[0] || "";
    const multiple = !byPower && keys.length > 1;
    category.hidden = !multiple;
    note.hidden = multiple;
    const names = keys.map(key => JSON.parse(key).join(" · "));
    const choices = names.map((name,index) => `<option value="${index}">${esc(name)}</option>`).join("");
    if (category.dataset.choices !== choices) {
      category.innerHTML = choices;
      category.dataset.choices = choices;
    }
    category.value = String(keys.indexOf(groupKey));
    category.onchange = () => { groupKey = keys[category.selectedIndex]; renderComparison(); };
    note.textContent = byPower ? "GPU 总功耗" : names[0] || "GPU 能效";
    note.title = note.textContent;
    const rows = (byPower ? power : groups.get(groupKey) || []).sort((a,b) => b.value - a.value);
    count.textContent = rows.length > 5 ? `${rows.length} 台中前 5 台` : `共 ${rows.length} 台`;
    const max = rows[0]?.value || 1;
    paintRanking(rows, max);
    list.hidden = !rows.length;
    empty.hidden = !!rows.length;
    empty.textContent = byPower ? "暂无完整的 GPU 功耗读数" : "暂无匹配的逐卡算力和功耗读数";
    rankPanel.classList.toggle("by-power",byPower);
  }
  rankPanel.querySelector(".overview-periods").addEventListener("click", event => {
    const button = event.target.closest("[data-compare-mode]");
    if (!button) return;
    mode = button.dataset.compareMode;
    for (const item of rankPanel.querySelectorAll("[data-compare-mode]")) item.setAttribute("aria-pressed", String(item === button));
    renderComparison();
  });

  const originalSummary = renderSummary;
  renderSummary = function () {
    originalSummary();
    splitValue(dashboard.querySelector("#summaryGpuPower"));
    for (const amount of dashboard.querySelectorAll("#summaryHashrateGroups strong")) splitValue(amount);
    const {total,online} = state.summary;
    const ratio = total > 0 ? clampPercent(100 * (online || 0) / total) : 0;
    const availability = dashboard.querySelector("#onlineRatio");
    availability.textContent = total ? `${Math.round(ratio)}% 在线 · ${Math.max(0, total - (online || 0))} 台离线` : "暂无设备";
    const split = dashboard.querySelector(".summary-total small");
    const linux = state.agents.filter(a => a.os_family === "linux").length;
    const win = state.agents.filter(a => a.os_family === "windows").length;
    split.textContent = linux + win === total && total ? `Linux ${linux} · Windows ${win}` : "已登记设备";
    const ratioIcon = dashboard.querySelector(".overview-summary-grid .icon-green");
    ratioIcon.style.setProperty("--online-ratio", ratio + "%");
    const gpuNote = dashboard.querySelector("#summaryGpuPowerNote");
    gpuNote.title = gpuNote.textContent;
    gpuNote.textContent = gpuNote.textContent.replace(" 张在线 GPU 已上报", " 张显卡").replace("；不含 CPU/主机", " · 仅 GPU");
    renderComparison();
  };
})();


// Enhance the existing drawer. Keep one set of bound OC controls and the detailed table.
(() => {
  const create = (tag, cls, text) => {
    const node = document.createElement(tag);
    node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };
  let compactCards = true;
  let showFlight = false;

  function boardEfficiency(agent, gpu, snapshot, watts) {
    const index = gpuMetricIndex(gpu);
    if (index == null || !(watts > 0) || snapshot.readings.length !== 1) return null;
    // Use unrounded per-board readings, with the same power attribution checks as the fleet.
    const status = snapshot.status;
    const details = miningHashrateDetails(status);
    const detail = details.find(d => Array.isArray(d?.gpu_hashrates)
      && d.gpu_hashrates.some(r => gpuHashrateReadingIndex(r) === index));
    if (!detail || !deviceHashrateEfficiency(agent, status, detail)) return null;
    const reading = detail.gpu_hashrates.find(r => gpuHashrateReadingIndex(r) === index);
    const rate = hashrateToHps(reading.hashrate, reading.hashrate_unit || detail.hashrate_unit || status.hashrate_unit);
    return rate == null || !Number.isFinite(rate / watts) ? null : formatHashrateEfficiency(rate / watts);
  }

  function addBoardStats(row, agent, gpu) {
    const fresh = overviewFreshOnlineAgent(agent) && gpu.driver_available !== false;
    const number = key => fresh ? gpuNumberValue(gpu[key]) : null;
    const power = number('power_w');
    const temp = number('temperature_c');
    const fan = number('fan_speed_percent');
    const limit = number('power_limit_w');
    const snapshot = fresh ? gpuMiningHashrateSnapshot(agent,gpu) : {readings:[]};
    const strip = create('div', 'board-readings');
    const cell = (name, cls, label) => {
      const block = create('div','board-stat '+cls);
      block.append(create('span','',name));
      const [value,...unit] = (label || '—').split(' ');
      const amount = create('b','',value);
      if (unit.length) amount.append(' ',create('small','',unit.join(' ')));
      block.append(amount);
      if (!label) block.classList.add('unavailable');
      strip.append(block);
      return block;
    };
    if (!snapshot.readings.length) cell('算力','rate');
    for (const r of snapshot.readings) {
      const block = cell(snapshot.readings.length > 1 ? r.identity : '算力','rate',r.amount);
      block.title = r.identity;
    }
    const efficiency = boardEfficiency(agent,gpu,snapshot,power);
    const ratio = cell('能效','efficiency',efficiency);
    ratio.title = efficiency ? '该卡算力 ÷ 同卡功耗' : '缺少可独立核对的算力和功耗';
    const temperature = temp != null && temp >= -40 && temp <= 150;
    cell('温度',temp >= 75 ? 'hot' : 'cool',temperature ? Math.round(temp)+' °C' : '');
    const usage = create('div','board-power');
    const validPower = power != null && power >= 0;
    usage.append(create('span','', '功耗'), create('b','', validPower ? Math.round(power)+' W' : '—'));
    if (limit > 0) usage.append(create('span','', '/ '+Math.round(limit)+' W'));
    const track = create('span','board-track');
    const bar = create('i','');
    if (validPower && limit > 0) {
      bar.style.width = Math.min(100,power/limit*100)+'%';
      track.append(bar);
      track.title = '功耗占当前功耗上限的比例';
    } else track.classList.add('unavailable');
    usage.append(track,create('span','', '风扇'),create('b','',fan != null && fan>=0 && fan<=100 ? Math.round(fan)+'%' : '—'));
    const summary = create('div','board-quick');
    summary.append(strip,usage);
    const hash = row.querySelector('.device-gpu-cell-hashrate');
    const raw = create('div','board-raw');
    raw.append(...hash.childNodes);
    hash.append(raw,summary);
    const model = row.querySelector('.device-gpu-model-heading');
    const modelName = gpuTileModelLabel(gpu.name, gpuMetricIndex(gpu));
    const short = create('span','board-model',/\bRTX\s/i.test(gpu.name || '') && !/^RTX\b/i.test(modelName) ? 'RTX '+modelName : modelName);
    short.title = gpu.name || '';
    model.append(short);
    model.parentElement.append(create('span','board-brand',gpuBoardLabel(gpu)));
  }

  function enhanceDrawer(content) {
    const agent = state.selectedAgent;
    const section = content.querySelector('.device-detail-gpus');
    if (!section || !agent || String(agent.id) !== content.dataset.agentId || section.querySelector('.board-switch')) return;
    const rows = [...section.querySelectorAll('.device-gpu-row')];
    const boards = Array.isArray(agent.metrics?.gpus) ? agent.metrics.gpus.filter(g => g && typeof g === 'object') : [];
    if (rows.length !== boards.length) return;
    rows.forEach((row,i)=>addBoardStats(row, agent, boards[i]));
    const header = section.querySelector('.drawer-section-head');
    const button = create('button','btn btn-small btn-secondary board-switch');
    button.type = 'button';
    const refreshView = () => {
      section.classList.toggle('board-grid',compactCards);
      button.textContent = compactCards ? '明细表' : '卡片';
      button.setAttribute('aria-label',compactCards ? '切换到显卡明细表' : '切换到显卡卡片');
    };
    button.addEventListener('click',()=>{ compactCards = !compactCards; refreshView(); });
    header.querySelector('h4').textContent = '显卡监控';
    header.insertBefore(button,header.querySelector('[data-device-gpu-oc-batch]'));
    refreshView();
    const flight = content.querySelector('.device-flight-summary');
    if (flight) {
      const toggle = create('button','board-flight-toggle');
      toggle.type = 'button';
      const summaryName = flight.querySelector('strong').textContent;
      const update = () => {
        flight.classList.toggle('flight-folded', !showFlight);
        toggle.setAttribute('aria-expanded',String(showFlight));
        toggle.textContent = '飞行表  ·  '+summaryName;
      };
      toggle.addEventListener('click',()=>{ showFlight=!showFlight; update(); });
      flight.before(toggle);
      update();
    }
  }

  const fields = {
    power_limit_w: ['功耗上限', 'W'],
    core_clock_offset_mhz: ['核心偏移', 'MHz'],
    core_clock_lock_mhz: ['核心锁频', 'MHz'],
    memory_clock_offset_mhz: ['显存偏移', 'MHz'],
    memory_clock_lock_mhz: ['显存锁频', 'MHz'],
    fan_percent: ['风扇转速', '%'],
  };
  function setupComparison(dialog) {
    const form = dialog.querySelector('form');
    const grid = form.querySelector('.device-gpu-oc-grid');
    const labels = [...grid.querySelectorAll('[data-device-gpu-control]')];
    const head = create('div','oc-compare-head');
    const origin = create('span','', '载入值');
    head.append(create('span','','参数'),origin,create('span','','待提交值'));
    grid.before(head);
    const summary = create('p','oc-change-list');
    summary.setAttribute('aria-live','polite');
    grid.after(summary);
    form.querySelector('.device-gpu-oc-target span').textContent='目标显卡';
    form.querySelector('.security-inline strong').textContent='仅调整当前显卡，请使用保守参数';
    form.querySelector('.security-inline span').textContent='实际可用范围受设备端开关、硬件限制、管理员权限与 NVML 驱动约束。';
    form.querySelector('#deviceGpuOcCapabilityHint + .field-hint').textContent='至少填写或明确清空一项。仅提交结构化参数。';
    for (const label of labels) {
      const key=label.dataset.deviceGpuControl;
      const [title,unit]=fields[key];
      const input=label.querySelector('input');
      input.placeholder='选填';
      input.setAttribute('aria-label',title+'（'+unit+'）');
      const caption=create('span','oc-caption',title);
      caption.append(create('span','oc-unit',unit));
      label.firstChild.replaceWith(caption);
      input.before(create('span','oc-prior'));
      const note=label.querySelector('small');
      if (key==='core_clock_lock_mhz') note.textContent='实际频率受硬件档位、温度与功耗保护影响。';
      if (key.endsWith('offset_mhz')) note.textContent='';
    }
    const paint = () => {
      const target = state.deviceGpuOcTarget;
      if (!dialog.open || !target) return;
      origin.textContent=target.hasSaved ? '已保存' : '载入值';
      const changes = [];
      let invalid = false;
      for (const label of labels) {
        const input=label.querySelector('input');
        const key=label.dataset.deviceGpuControl;
        if (input.disabled || !target.capabilities.includes(key)) continue;
        const old=target.initialSetting?.[key] ?? null;
        const format=value=>value==null?'未设置':(key.endsWith('offset_mhz') && value>0 ? '+' : '')+String(value);
        const before=format(old);
        const bad=!input.validity.valid;
        const next=input.value==='' ? null : Number(input.value);
        const dirty=bad || (old==null ? next!==null : next===null || Number(old)!==next);
        const prior=label.querySelector('.oc-prior');
        prior.textContent=before;
        label.classList.toggle('oc-changed', dirty);
        label.classList.toggle('oc-invalid',bad);
        if(key==='power_limit_w') label.querySelector('small').textContent=input.max ? '可设范围 '+input.min+' – '+input.max+' W' : '以驱动支持的功耗范围为准';
        if (bad) invalid=true;
        if (dirty) changes.push(fields[key][0]+'  '+before+' → '+(bad ? '请检查输入' : next==null ? '恢复默认' : format(next)+' '+fields[key][1]));
      }
      summary.classList.toggle('oc-invalid',invalid);
      summary.classList.toggle('oc-has-changes',!!changes.length);
      summary.textContent=changes.length ? changes.join('  ·  ') : '参数尚未修改';
    };
    form.addEventListener('input',paint);
    new MutationObserver(paint).observe(dialog,{attributes:true,attributeFilter:['open']});
    paint();
  }
  function install() {
    const content = document.querySelector('#drawerContent');
    const oc = document.querySelector('#deviceGpuOcDialog');
    if(content) {
      state.enhanceDrawer = enhanceDrawer;
      enhanceDrawer(content);
    }
    if (oc) setupComparison(oc);
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',install,{once:true});
  else install();
})();


// Retain the existing forms, bindings and accounting model. Only their presentation changes.
(() => {
  const page = document.getElementById("workloadPage");
  const summary = page?.querySelector("#workloadSummary");
  if (!summary || page.querySelector("#workloadSettingsToggle")) return;
  const head = page.querySelector(".workload-page-head");
  const description = head.querySelector("small");
  const form = page.querySelector("#workloadRangeForm");
  const toolbar = document.createElement("div");
  toolbar.className = "wl-tools";
  toolbar.append(form.querySelector(".workload-presets"));
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "btn btn-secondary btn-small";
  toggle.id = "workloadSettingsToggle";
  toggle.setAttribute("aria-controls", "workloadSettingsBody");
  toggle.innerHTML = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M2 6h3m5 0h8M2 14h8m5 0h3"/><circle cx="7.5" cy="6" r="2.5"/><circle cx="12.5" cy="14" r="2.5"/></svg><span>筛选与设置</span>';
  toolbar.append(toggle);
  head.append(toolbar);
  const settings = document.createElement("div");
  settings.id = "workloadSettingsBody";
  form.before(settings);
  settings.append(form, page.querySelector(".workload-coin-settings"),
    page.querySelector("#workloadOwnersPanel"), page.querySelector("#workloadSettlementNoteForm"));
  // Keep the explanation accessible even when filter controls are collapsed.
  const explanation = document.createElement("details");
  explanation.className = "wl-help";
  explanation.innerHTML = "<summary>工作量与分配说明</summary>";
  explanation.append(page.querySelector(".workload-range-note"));
  summary.after(explanation);
  function openSettings(open) {
    settings.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.querySelector("span").textContent = open ? "收起设置" : "筛选与设置";
  }
  openSettings(false);
  toggle.addEventListener("click", () => openSettings(settings.hidden));
  form.addEventListener("invalid", () => openSettings(true), true);
  page.querySelector("#workloadError").addEventListener("click", () => openSettings(true));
  let closeAfterQuery = false;
  form.addEventListener("submit", () => { closeAfterQuery = true; });

  const number = new Intl.NumberFormat("zh-CN", {maximumFractionDigits:0});
  function metric(label, amount, unit, icon, tone) {
    return `<div class="wl-metric ${tone}"><div><svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" fill="none" aria-hidden="true">${icon}</svg>${label}</div>
      <strong>${escapeHtml(amount)}${unit ? ` <small>${unit}</small>` : ""}</strong></div>`;
  }
  function syncResult() {
    if (closeAfterQuery && !state.workloadLoading) {
      closeAfterQuery = false;
      if (!state.workloadError && settings.contains(document.activeElement)) {
        openSettings(false);
        toggle.focus({ preventScroll:true });
      }
    }
    const card = summary.querySelector(".workload-combined-card");
    const data = state.workload;
    // Use the returned query interval, never a range the user is still editing.
    const start = Date.parse(data?.from);
    const end = Date.parse(data?.to);
    const stamp = date => localDateTimeInputValue(new Date(date)).replace("T", " ");
    const sinceSettlement = state.workloadFollowSettlement && start === Date.parse(state.settlementNote?.settlement_at);
    description.textContent = card && Number.isFinite(start) && Number.isFinite(end)
      ? (sinceSettlement ? "自结算起 · " : "") + stamp(start) + " 至 " + stamp(end)
      : "按所选币种权重折算，原始积分保持不变";
    const presetButtons = toolbar.querySelectorAll("[data-workload-preset]");
    presetButtons.forEach(b => b.setAttribute("aria-pressed", String(b.classList.contains("active"))));
    if (!card || card.querySelector(".workload-totals")) return;
    const model = workloadCombinedModel();
    const count = model.rows.reduce((sum, item) => sum + item.agent_ids.size, 0);
    const revenue = workloadRevenueTotal();
    const total = model.ready ? formatWorkloadWeightedAmount(model.total).replace(/ WU$/, "")
      : model.detailUnavailable ? "明细不完整" : model.overflow ? "超出范围" : "待设置权重";
    const metrics = document.createElement("div");
    metrics.className = "workload-totals";
    metrics.innerHTML =
      metric("所选币种全矿场工作量", total, model.ready ? "WU" : "",
        '<path d="M3 20h18M5 16v-5m6 5V4m6 12V8"/>', "wl-total") +
      metric("结果设备", number.format(count), "台",
        '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8"/>', "wl-devices") +
      metric("分配总金额", formatWorkloadRevenue(revenue), "",
        '<path d="M3 8V6a2 2 0 0 1 2-2h12v4M3 8h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8Zm18 4h-6v4h6"/>', "wl-amount");
    card.querySelector("header").replaceWith(metrics);
    const legend = card.querySelector(".workload-coin-legend");
    legend.insertAdjacentHTML("afterbegin", "<strong>分配明细</strong>");
    const list = card.querySelector(".workload-device-list");
    list.insertAdjacentHTML("beforebegin", '<div class="wl-table-head" aria-hidden="true"><span>设备 / 归属人</span><span>原始积分</span><span>折算工作量</span><span>全矿场占比</span><span>分配金额</span></div>');
    const prompt = card.querySelector(".workload-fold-notice") || summary.querySelector(".workload-state");
    if (prompt && (model.missing.length || model.overflow)) {
      const fix = document.createElement("button");
      fix.type = "button";
      fix.className = "text-button";
      fix.textContent = "调整权重";
      fix.addEventListener("click", () => {
        openSettings(true);
        const inputs = Array.from(settings.querySelectorAll("[data-workload-weight]:enabled"));
        (inputs.find(field => model.missing.includes(field.dataset.workloadWeight)) || inputs[0])?.focus();
      });
      prompt.append(fix);
    }
  }
  // The controller replaces the direct child on each successful query or preference edit.
  new MutationObserver(syncResult).observe(summary, {childList:true});
  syncResult();
})();


}
if (document.documentElement?.dataset?.consoleMounted === "1") {
  document.documentElement.dataset.consoleReady = "1";
  void boot();
  installConsoleViews();
} else {
  document.addEventListener("DOMContentLoaded", installConsoleViews, {once:true});
}
