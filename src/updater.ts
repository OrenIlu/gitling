// Self-update: checks GitHub Releases (latest.json, signed by the release
// workflow), tells the user once per new version, and installs on request.
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";

export type UpdatePhase = "idle" | "checking" | "downloading" | "installing" | "error";

type Hooks = {
  /** The version the user was already notified about. */
  notifiedVersion(): string;
  markNotified(version: string): void;
  /** Called whenever the state below changes, to re-render. */
  changed(): void;
};

export class Updater {
  available: Update | null = null;
  phase: UpdatePhase = "idle";
  progress = 0; // 0..1 while downloading
  error = "";
  /** Result of the last manual check, for the Settings row. */
  note = "";
  dismissed = "";
  private lastCheck = 0;

  constructor(private hooks: Hooks) {}

  /** True when the banner should show. */
  get showBanner() {
    return !!this.available && (this.phase !== "idle" || this.dismissed !== this.available.version);
  }

  /** Checks at most every `minGapMs` (background checks); manual checks always run. */
  async check(manual = false, minGapMs = 6 * 3600_000) {
    if (this.phase === "checking" || this.phase === "downloading" || this.phase === "installing") return;
    if (!manual && Date.now() - this.lastCheck < minGapMs) return;
    this.lastCheck = Date.now();
    this.phase = "checking";
    if (manual) this.note = "Checking…";
    this.hooks.changed();
    try {
      const u = await check();
      this.phase = "idle";
      if (u) {
        this.available = u;
        this.note = `Version ${u.version} is available`;
        if (manual) this.dismissed = "";
        await this.notify(u.version);
      } else {
        this.available = null;
        this.note = manual ? "You're on the latest version" : "";
      }
    } catch (e) {
      this.phase = "idle";
      // Background checks fail quietly (offline, no release yet); manual ones say why.
      if (manual) this.note = `Couldn't check for updates: ${String(e)}`;
    }
    this.hooks.changed();
  }

  async install() {
    const u = this.available;
    if (!u || this.phase === "downloading" || this.phase === "installing") return;
    this.phase = "downloading";
    this.progress = 0;
    this.error = "";
    this.hooks.changed();
    let total = 0;
    let got = 0;
    try {
      await u.downloadAndInstall((ev) => {
        if (ev.event === "Started") total = ev.data.contentLength ?? 0;
        else if (ev.event === "Progress") {
          got += ev.data.chunkLength;
          this.progress = total ? Math.min(1, got / total) : 0;
          this.hooks.changed();
        } else if (ev.event === "Finished") {
          this.phase = "installing";
          this.hooks.changed();
        }
      });
      // On Windows the installer usually closes Gitling itself; relaunch covers the rest.
      await relaunch();
    } catch (e) {
      this.phase = "error";
      this.error = String(e);
      this.hooks.changed();
    }
  }

  dismiss() {
    if (this.available) this.dismissed = this.available.version;
    if (this.phase === "error") this.phase = "idle";
    this.hooks.changed();
  }

  /** One Windows notification per new version. */
  private async notify(version: string) {
    if (this.hooks.notifiedVersion() === version) return;
    this.hooks.markNotified(version);
    try {
      let ok = await isPermissionGranted();
      if (!ok) ok = (await requestPermission()) === "granted";
      if (ok)
        sendNotification({
          title: `Gitling ${version} is available`,
          body: "Open Gitling from the tray to install it.",
        });
    } catch {
      /* the banner still shows */
    }
  }
}
