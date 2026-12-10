const KEY = 'easystart-device-id';
/** Anonymous browser identifier used only for an activity list, never for authentication. */
export function deviceId(): string {
  let id = localStorage.getItem(KEY);
  if (!id) { id = crypto.randomUUID(); localStorage.setItem(KEY, id); }
  return id;
}
export function browserLabel(agent: string): string {
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'Browser';
  const device = /Mobile|Android|iPhone/i.test(agent) ? 'mobile' : 'desktop';
  return `${browser} · ${device}`;
}
