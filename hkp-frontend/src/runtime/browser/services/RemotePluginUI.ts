import { AppInstance, ServiceClass } from "hkp-frontend/src/types";
import ServiceBase from "./ServiceBase";
import {
  MOUNT_FIELD,
  parseMountRef,
} from "hkp-frontend/src/runtime/board/mount";
import type { BoardCoordinator } from "hkp-frontend/src/core/coordinator";
import RemotePluginUIView from "./RemotePluginUIView";

const serviceId = "hookup.to/service/remote-plugin-ui";
const serviceName = "Remote Plugin UI";

export type RemotePluginParameter = {
  address: string;
  identifier: string;
  name: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  strings?: string[];
};

export type RemoteUiInputEvent = {
  type:
    | "mouseDown"
    | "mouseUp"
    | "mouseMove"
    | "click"
    | "doubleClick"
    | "rightClick"
    | "drag"
    | "scroll"
    | "keyDown"
    | "keyUp";
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  button?: number;
  clickCount?: number;
  deltaX?: number;
  deltaY?: number;
  key?: string;
  keyCode?: number;
  modifiers?: {
    shift?: boolean;
    alt?: boolean;
    ctrl?: boolean;
    meta?: boolean;
  };
};

type State = {
  url: string;
  __hkpMount: string;
  fps: number;
  format: "jpeg" | "png";
  quality: number;
  active: boolean;
};

/**
 * Resolves the concrete base URL of the remote instrument webservice,
 * preferring `__hkpMount`, then resolving any `hkp-mount://` reference through
 * the browser runtime's board coordinator, then falling back to raw `url`.
 */
export function resolveBaseUrl(
  url: string,
  mount: string,
  coordinator?: Pick<BoardCoordinator, "resolveMountUrl"> | null,
): string {
  const fromMount = mount
    ? parseMountRef(mount)
      ? (coordinator?.resolveMountUrl(mount) ?? "")
      : mount
    : "";
  if (fromMount) {
    return fromMount.replace(/\/+$/, "");
  }
  const fromUrl = url
    ? parseMountRef(url)
      ? (coordinator?.resolveMountUrl(url) ?? "")
      : url
    : "";
  return fromUrl.replace(/\/+$/, "");
}

/**
 * Maps browser client pointer coordinates inside a scaled `<img>` element back
 * to the plugin editor's native top-left coordinate space.
 */
export function mapPointerToPlugin(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  pluginWidth: number,
  pluginHeight: number,
): { x: number; y: number } {
  if (rect.width <= 0 || rect.height <= 0) {
    return { x: 0, y: 0 };
  }
  const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
  return {
    x: nx * pluginWidth,
    y: ny * pluginHeight,
  };
}

/** How often to look whether the endpoint's client shows the plugin's UI. */
const FOLLOW_MS = 250;

/**
 * The plugin's UI, as a picture that is fetched again and again.
 *
 * Capturing it costs the runtime a lot more than playing does. So while a DAW
 * plays the instrument, the picture is live when the DAW shows the plugin's UI
 * itself: the endpoint says so in `connectionStatus.showsUi`. Each time that
 * changes it decides anew, and the board's own `active` (the Live/Pause button)
 * does in between. Only `active` is saved with the board.
 */
class RemotePluginUI extends ServiceBase<State> {
  private followTimer: ReturnType<typeof setInterval> | null = null;
  // What the client said last, and whether that is what counts.
  private clientShowsUi: boolean | undefined;
  private followed: boolean | undefined;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private refreshSoonTimer: ReturnType<typeof setTimeout> | null = null;
  private frameInFlight = false;
  private currentFrameUrl: string | null = null;
  private width = 0;
  private height = 0;
  private pluginName = "";
  private parameters: RemotePluginParameter[] = [];
  private lastError = "";
  private destroyed = false;

  constructor(
    app: AppInstance,
    board: string,
    descriptor: ServiceClass,
    id: string,
  ) {
    super(app, board, descriptor, id, {
      url: "",
      __hkpMount: "",
      fps: 5,
      format: "jpeg",
      quality: 0.8,
      active: true,
    });
  }

  private baseUrl(): string {
    return resolveBaseUrl(
      this.state.url,
      this.state.__hkpMount,
      this.app.coordinator,
    );
  }

  private isLive(): boolean {
    return this.followed ?? this.state.active;
  }

  /**
   * Reads from the board and asks nobody. A client that leaves or does not say
   * changes nothing: what it said last stands.
   */
  private followClient() {
    const ref = parseMountRef(this.state.url) ?? parseMountRef(this.state.__hkpMount);
    const coordinator = this.app.coordinator;
    if (!ref || !coordinator) {
      return;
    }
    const endpoint = coordinator.getServiceState(
      ref.runtimeId,
      ref.serviceUuid,
    ) as { connectionStatus?: { showsUi?: unknown } } | null | undefined;
    const shows = endpoint?.connectionStatus?.showsUi;
    if (typeof shows !== "boolean") {
      // Whoever connects next decides, also if it says the same.
      this.clientShowsUi = undefined;
      return;
    }
    if (shows === this.clientShowsUi) {
      return;
    }
    this.clientShowsUi = shows;
    const wasLive = this.isLive();
    this.followed = shows;
    if (shows !== wasLive) {
      this.app.notify(this, { active: shows });
      this.syncPolling(false);
    }
  }

  private startFollowing() {
    if (!this.followTimer && !this.destroyed) {
      this.followTimer = setInterval(() => this.followClient(), FOLLOW_MS);
    }
  }

  configure(config: any) {
    if (!config || typeof config !== "object") {
      return;
    }

    let endpointChanged = false;
    let pollChanged = false;

    if (typeof config.url === "string" && config.url !== this.state.url) {
      this.state.url = config.url;
      this.app.notify(this, { url: this.state.url });
      endpointChanged = true;
    }

    if (
      typeof config[MOUNT_FIELD] === "string" &&
      config[MOUNT_FIELD] !== this.state.__hkpMount
    ) {
      this.state.__hkpMount = config[MOUNT_FIELD];
      this.app.notify(this, { [MOUNT_FIELD]: this.state.__hkpMount });
      endpointChanged = true;
    }

    if (typeof config.fps === "number" && Number.isFinite(config.fps)) {
      const clamped = Math.max(1, Math.min(15, Math.round(config.fps)));
      if (clamped !== this.state.fps) {
        this.state.fps = clamped;
        this.app.notify(this, { fps: clamped });
        pollChanged = true;
      }
    }

    if (config.format === "jpeg" || config.format === "png") {
      if (config.format !== this.state.format) {
        this.state.format = config.format;
        this.app.notify(this, { format: config.format });
      }
    }

    if (
      typeof config.quality === "number" &&
      Number.isFinite(config.quality)
    ) {
      this.state.quality = Math.max(0.1, Math.min(1.0, config.quality));
      this.app.notify(this, { quality: this.state.quality });
    }

    if (typeof config.active === "boolean") {
      const wasLive = this.isLive();
      this.state.active = config.active;
      this.followed = undefined;
      if (config.active !== wasLive) {
        this.app.notify(this, { active: config.active });
        pollChanged = true;
      }
    }

    if (config.command && typeof config.command === "object") {
      const { action } = config.command;
      if (action === "sendInput" && config.command.event) {
        void this.sendInput(config.command.event);
      } else if (
        action === "setParameter" &&
        config.command.address !== undefined &&
        typeof config.command.value === "number"
      ) {
        void this.setParameter(
          String(config.command.address),
          config.command.value,
        );
      } else if (action === "refresh") {
        void this.fetchInfoAndFrame();
      } else if (action === "sync") {
        this.emitSnapshot();
        if (this.baseUrl() && !this.currentFrameUrl && !this.frameInFlight) {
          void this.fetchInfoAndFrame();
        }
      } else if (action === "closeEditor") {
        void this.closeRemoteEditor();
      }
    }

    this.startFollowing();
    if (endpointChanged) {
      // Before the first picture, which the client may not want taken.
      this.clientShowsUi = undefined;
      this.followed = undefined;
      this.followClient();
    }
    if (endpointChanged || pollChanged) {
      this.syncPolling(endpointChanged);
    }
  }

  private syncPolling(fetchMeta: boolean) {
    this.stopPolling();
    if (!this.isLive() || this.destroyed) {
      return;
    }

    const hasTarget = Boolean(this.state.url || this.state.__hkpMount);
    if (!hasTarget) {
      return;
    }

    const base = this.baseUrl();
    if (base) {
      if (fetchMeta || this.width === 0) {
        void this.fetchInfoAndFrame();
      } else {
        void this.fetchFrame();
      }
    }

    // Keep polling even while a `hkp-mount://` reference is still waiting for
    // the remote runtime to finish starting up; as soon as the coordinator
    // resolves the mount address, the next tick fetches `/ui` and `/ui/frame`.
    const intervalMs = Math.max(66, Math.round(1000 / this.state.fps));
    this.pollTimer = setInterval(() => {
      const resolved = this.baseUrl();
      if (!resolved) {
        return;
      }
      if (this.width === 0) {
        void this.fetchInfoAndFrame();
      } else {
        void this.fetchFrame();
      }
    }, intervalMs);
  }

  private stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.refreshSoonTimer) {
      clearTimeout(this.refreshSoonTimer);
      this.refreshSoonTimer = null;
    }
  }

  private scheduleQuickRefresh(delayMs = 35) {
    if (this.destroyed) {
      return;
    }
    if (this.refreshSoonTimer) {
      clearTimeout(this.refreshSoonTimer);
    }
    this.refreshSoonTimer = setTimeout(() => {
      this.refreshSoonTimer = null;
      void this.fetchFrame();
    }, delayMs);
  }

  private emitSnapshot() {
    const resolved = this.baseUrl();
    this.app.notify(this, {
      ...this.state,
      active: this.isLive(),
      ...(resolved ? { [MOUNT_FIELD]: resolved } : {}),
      frameUrl: this.currentFrameUrl,
      width: this.width,
      height: this.height,
      pluginName: this.pluginName,
      parameters: this.parameters,
      error: this.lastError,
    });
  }

  async fetchInfo(): Promise<void> {
    const base = this.baseUrl();
    if (!base || this.destroyed) {
      return;
    }
    try {
      const resp = await fetch(`${base}/ui`, { cache: "no-store" });
      if (!resp.ok) {
        this.lastError = `UI info failed (${resp.status})`;
        this.app.notify(this, { error: this.lastError });
        return;
      }
      const info = await resp.json();
      if (this.destroyed) {
        return;
      }
      if (typeof info.width === "number") this.width = info.width;
      if (typeof info.height === "number") this.height = info.height;
      if (typeof info.pluginName === "string") this.pluginName = info.pluginName;
      if (Array.isArray(info.parameters)) this.parameters = info.parameters;
      this.lastError = "";
      this.app.notify(this, {
        [MOUNT_FIELD]: base,
        width: this.width,
        height: this.height,
        pluginName: this.pluginName,
        parameters: this.parameters,
        error: "",
      });
    } catch (err: any) {
      if (!this.destroyed) {
        this.lastError = String(err?.message ?? err);
        this.app.notify(this, { error: this.lastError });
      }
    }
  }

  async fetchFrame(): Promise<void> {
    const base = this.baseUrl();
    if (!base || this.frameInFlight || this.destroyed) {
      return;
    }
    this.frameInFlight = true;
    try {
      const qs = new URLSearchParams({
        format: this.state.format,
        quality: String(this.state.quality),
      }).toString();
      const resp = await fetch(`${base}/ui/frame?${qs}`, {
        cache: "no-store",
      });
      if (!resp.ok) {
        this.lastError = `Frame failed (${resp.status})`;
        this.app.notify(this, { error: this.lastError });
        return;
      }
      const wHeader = Number(resp.headers.get("x-ui-width"));
      const hHeader = Number(resp.headers.get("x-ui-height"));
      if (wHeader > 0) this.width = wHeader;
      if (hHeader > 0) this.height = hHeader;

      const blob = await resp.blob();
      if (this.destroyed) {
        return;
      }
      const nextUrl = URL.createObjectURL(blob);
      const prevUrl = this.currentFrameUrl;
      this.currentFrameUrl = nextUrl;
      this.lastError = "";

      this.app.notify(this, {
        [MOUNT_FIELD]: base,
        frameUrl: nextUrl,
        width: this.width,
        height: this.height,
        error: "",
      });

      if (prevUrl) {
        setTimeout(() => URL.revokeObjectURL(prevUrl), 200);
      }
    } catch (err: any) {
      if (!this.destroyed) {
        this.lastError = String(err?.message ?? err);
        this.app.notify(this, { error: this.lastError });
      }
    } finally {
      this.frameInFlight = false;
    }
  }

  async fetchInfoAndFrame(): Promise<void> {
    await this.fetchInfo();
    await this.fetchFrame();
  }

  async sendInput(event: RemoteUiInputEvent): Promise<void> {
    const base = this.baseUrl();
    if (!base || this.destroyed) {
      return;
    }
    try {
      await fetch(`${base}/ui/input`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(event),
      });
      this.scheduleQuickRefresh(35);
    } catch (err: any) {
      if (!this.destroyed) {
        this.app.notify(this, { error: String(err?.message ?? err) });
      }
    }
  }

  async setParameter(address: string, value: number): Promise<void> {
    const base = this.baseUrl();
    if (!base || this.destroyed) {
      return;
    }
    this.parameters = this.parameters.map((p) =>
      p.address === address ? { ...p, value } : p,
    );
    this.app.notify(this, { parameters: this.parameters });
    try {
      await fetch(`${base}/ui/parameter`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address, value }),
      });
      this.scheduleQuickRefresh(35);
    } catch (err: any) {
      if (!this.destroyed) {
        this.app.notify(this, { error: String(err?.message ?? err) });
      }
    }
  }

  async closeRemoteEditor(): Promise<void> {
    this.state.active = false;
    this.followed = undefined;
    this.stopPolling();
    this.app.notify(this, { active: false });
    const base = this.baseUrl();
    if (!base) {
      return;
    }
    try {
      await fetch(`${base}/ui/close`, { method: "POST" });
    } catch {
      // Ignore network errors while closing.
    }
  }

  async process(params: any) {
    if (params && typeof params === "object" && typeof params.type === "string") {
      await this.sendInput(params as RemoteUiInputEvent);
    } else {
      await this.fetchFrame();
    }
    return params;
  }

  destroy() {
    this.destroyed = true;
    this.stopPolling();
    if (this.followTimer) {
      clearInterval(this.followTimer);
      this.followTimer = null;
    }
    if (this.currentFrameUrl) {
      URL.revokeObjectURL(this.currentFrameUrl);
      this.currentFrameUrl = null;
    }
  }
}

const descriptor = {
  serviceName,
  serviceId,
  create: (
    app: AppInstance,
    board: string,
    descriptor: ServiceClass,
    id: string,
  ) => new RemotePluginUI(app, board, descriptor, id),
  createUI: RemotePluginUIView,
};

export default descriptor;
