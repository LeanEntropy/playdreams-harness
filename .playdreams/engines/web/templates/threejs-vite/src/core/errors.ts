// Global error trap. Captures uncaught errors and unhandled promise rejections
// into a buffer so tests can assert the game ran clean without racing the
// console. Exposed to tests via __GAME_TEST__.getErrors().

const buffer: string[] = [];
let installed = false;

export function installErrorTrap(): void {
  if (installed) {
    return;
  }
  installed = true;

  window.addEventListener("error", (event) => {
    buffer.push(event.message || String(event.error));
  });
  window.addEventListener("unhandledrejection", (event) => {
    buffer.push(`unhandledrejection: ${String(event.reason)}`);
  });
}

export function getErrors(): string[] {
  return buffer.slice();
}
