import { useEffect, useState } from 'react';
import type { DiffSpec, FileDiff, RepositorySession } from '../model/repository';
import { repositoryStorageKey } from '../model/ssh';
import { Icons } from './icons';

const storageKey = 'gitty:reviewed-patches:v1';
const limit = 256;
const digest = /^[a-f0-9]{64}$/;

function checkpoints(): Map<string, string> {
  const stored = localStorage.getItem(storageKey);
  let entries: unknown;
  try { entries = JSON.parse(stored ?? '[]'); } catch { return new Map(); }
  if (!Array.isArray(entries) || entries.length > limit || !entries.every(item =>
    Array.isArray(item) && item.length === 2 && typeof item[0] === 'string' &&
    typeof item[1] === 'string' && digest.test(item[1]))) return new Map();
  return new Map(entries);
}

function save(entries: Map<string, string>) {
  localStorage.setItem(storageKey, JSON.stringify([...entries].slice(-limit)));
}

export function ReviewCheckpoint({ session, spec, diff, notify }: {
  session: RepositorySession; spec: DiffSpec; diff: FileDiff; notify: (message: string) => void;
}) {
  const scope = JSON.stringify([repositoryStorageKey(session.location, session.root), session.commonDir, spec, diff.path]);
  const fingerprint = !diff.truncated && !diff.binary && !diff.image && spec.kind !== 'conflict' &&
    diff.reviewFingerprint && digest.test(diff.reviewFingerprint) ? diff.reviewFingerprint : null;
  const [marked, setMarked] = useState<{ scope: string; fingerprint: string } | null>(null);
  const reviewed = marked?.scope === scope && marked.fingerprint === fingerprint;

  useEffect(() => {
    try {
      const entries = checkpoints();
      const previous = entries.get(scope);
      if (previous && previous !== fingerprint) {
        entries.delete(scope);
        save(entries);
      }
      setMarked(fingerprint && previous === fingerprint ? { scope, fingerprint } : null);
    } catch {
      setMarked(null);
      notify('Could not read or update local review checkpoints.');
    }
  }, [scope, fingerprint, notify]);

  if (!fingerprint) return null;
  function toggle() {
    if (!fingerprint) return;
    try {
      const entries = checkpoints();
      if (reviewed) entries.delete(scope);
      else entries.set(scope, fingerprint);
      save(entries);
      setMarked(reviewed ? null : { scope, fingerprint });
    } catch {
      notify('Could not save this review checkpoint on this device.');
    }
  }

  return <button type="button" className="secondary-button compact diff-reviewed" aria-label="Reviewed"
    aria-pressed={reviewed} title={reviewed ? 'Remove local review checkpoint' : 'Mark this patch reviewed on this device'}
    onClick={toggle}>{reviewed && <Icons.Check size={14} aria-hidden="true" />}Reviewed</button>;
}
