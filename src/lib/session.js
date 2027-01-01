// Public discovery works even when auth is absent, offline, or still loading.
let backend;
let loading;
export function currentUser() {
  return backend?.auth.currentUser ?? null;
}

export function connect() {
  if (!import.meta.env.PUBLIC_FIREBASE_API_KEY?.trim()) return Promise.resolve(null);
  loading ??= import('./firebase.js').then(module => {
    backend = module;
    return module;
  }).catch(() => {
    loading = undefined;
    return null;
  });
  return loading;
}

export async function directoryDb() {
  if (!await connect()) throw new Error('Account service is unavailable.');
  return import('./dbUtils.js');
}
