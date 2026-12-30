/**
 * Starts a module worker under the page's Content-Security-Policy, which enforces Trusted Types. The one policy here
 * lets through scripts of this site only. The page needs `<meta name="s3-worker">`, or scripts/csp.mjs blocks workers.
 */
interface ScriptUrlPolicy {
  createScriptURL(url: string): string;
}
interface TrustedTypesFactory {
  createPolicy(name: string, rules: ScriptUrlPolicy): ScriptUrlPolicy;
}

let policy: ScriptUrlPolicy | undefined;
const rules: ScriptUrlPolicy = {
  createScriptURL(url) {
    const u = new URL(url, location.href);
    if (u.origin !== location.origin) throw new TypeError(`not a script of this site: ${url}`);
    return u.href;
  },
};

/** `url` comes from `import url from './x.worker.ts?worker&url'`. */
export function startWorker(url: string): Worker {
  const tt = (window as unknown as { trustedTypes?: TrustedTypesFactory }).trustedTypes;
  policy ??= tt ? tt.createPolicy('s3-worker', rules) : rules;
  return new Worker(policy.createScriptURL(url), { type: 'module' });
}
