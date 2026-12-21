// Device state probes: power source, CPU and GPU load before a run. A busy or battery-powered
// device makes a result PENDING, never PASS. Probes that fail are reported as "unknown".

import fs from "node:fs";
import os from "node:os";
import { execFileSync } from "../../lib/env-child.mjs";

function run(cmd, args, timeout = 8000) {
  try {
    return execFileSync(cmd, args, {
      encoding: "utf8",
      timeout,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export function probePower(platform = process.platform) {
  if (platform === "win32") {
    const out = run("powershell.exe", [
      "-NoProfile",
      "-Command",
      'Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.SystemInformation]::PowerStatus; "$($p.PowerLineStatus)|$($p.BatteryLifePercent)"',
    ]);
    if (!out) return { source: "unknown" };
    const [line, pctStr] = out.split("|");
    return {
      source: line === "Online" ? "ac" : line === "Offline" ? "battery" : "unknown",
      batteryPct: Number(pctStr),
    };
  }
  if (platform === "darwin") {
    const out = run("pmset", ["-g", "batt"]);
    if (!out) return { source: "unknown" };
    return {
      source: /AC Power/.test(out) ? "ac" : /Battery Power/.test(out) ? "battery" : "unknown",
    };
  }
  try {
    const dir = "/sys/class/power_supply";
    for (const d of fs.readdirSync(dir)) {
      const online = `${dir}/${d}/online`;
      if (fs.existsSync(online) && /^(AC|ADP|ACAD)/i.test(d))
        return { source: fs.readFileSync(online, "utf8").trim() === "1" ? "ac" : "battery" };
    }
    return { source: "ac-assumed (no battery found)" };
  } catch {
    return { source: "unknown" };
  }
}

/** Whole-machine CPU busy % over sampleMs. */
export async function probeCpu(sampleMs = 1000) {
  const snap = () => os.cpus().map((c) => c.times);
  const a = snap();
  await new Promise((r) => setTimeout(r, sampleMs));
  const b = snap();
  let idle = 0;
  let total = 0;
  for (let i = 0; i < a.length; i++) {
    const t0 = a[i];
    const t1 = b[i];
    const tot = Object.keys(t1).reduce((s, k) => s + (t1[k] - t0[k]), 0);
    total += tot;
    idle += t1.idle - t0.idle;
  }
  return { busyPct: total ? Math.round((100 * (total - idle)) / total) : null, cores: a.length };
}

/** NVIDIA only (optional): name, utilisation, graphics clock. */
export function probeNvidia() {
  const out = run("nvidia-smi", [
    "--query-gpu=name,utilization.gpu,clocks.gr,temperature.gpu",
    "--format=csv,noheader,nounits",
  ]);
  if (!out) return null;
  const [name, util, clock, temp] = out
    .split("\n")[0]
    .split(",")
    .map((s) => s.trim());
  return { name, utilPct: Number(util), clockMHz: Number(clock), tempC: Number(temp) };
}

/**
 * rules: { requireAc: true, maxCpuBusyPct: 50, maxGpuUtilPct: 30 }
 * Returns pending reasons (empty = device OK).
 */
export function evaluateDevice(probe, rules = {}) {
  const reasons = [];
  const { requireAc = true, maxCpuBusyPct = 50, maxGpuUtilPct = 30 } = rules;
  if (requireAc && probe.power?.source === "battery") reasons.push("battery");
  if (requireAc && probe.power?.source === "unknown") reasons.push("power-unknown");
  if (probe.cpu?.busyPct != null && probe.cpu.busyPct > maxCpuBusyPct)
    reasons.push(`cpu-busy-${probe.cpu.busyPct}%`);
  if (probe.gpu?.utilPct != null && probe.gpu.utilPct > maxGpuUtilPct)
    reasons.push(`gpu-busy-${probe.gpu.utilPct}%`);
  return reasons;
}

export async function probeDevice() {
  return {
    at: new Date().toISOString(),
    host: os.hostname(),
    platform: process.platform,
    power: probePower(),
    cpu: await probeCpu(),
    gpu: probeNvidia(),
  };
}
