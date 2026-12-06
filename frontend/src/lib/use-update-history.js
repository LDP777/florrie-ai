import { useCallback, useEffect, useMemo, useState } from 'react';
import { APP_UPDATES } from '../pages/app-updates.js';
import { isNativeApp } from './platform.js';
import { changesSince, historyKey, readHistory } from './update-history.js';

const cacheKey = 'florrie.updates.v1';
const installedKey = historyKey(APP_UPDATES);
const bundledIds = new Set(APP_UPDATES.flatMap(day => day.changes.map(c => c.id)));
const seenKey = owner => cacheKey + '.seen.' + owner;

function savedHistory() {
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey));
    const saved = readHistory(cached?.feed, APP_UPDATES);
    // On an app upgrade, prefer its newer built-in copy to an old same-day cache.
    if (saved && (cached.installed === installedKey || saved[0].date > APP_UPDATES[0].date)) return saved;
  } catch { /* Storage can be unavailable on a private device. */ }
  return APP_UPDATES;
}

function lastSeen(owner) {
  try { return owner && localStorage.getItem(seenKey(owner)); } catch { return null; }
}

export function useUpdateHistory(owner, reading = false) {
  const [releases, setReleases] = useState(savedHistory);
  const [seen, setSeen] = useState(() => lastSeen(owner));
  const [status, setStatus] = useState('checking');
  const [attempt, setAttempt] = useState(0);
  const refresh = useCallback(() => setAttempt(n => n + 1), []);
  const latest = historyKey(releases);
  // Keep the labels visible during this visit, including a later feed response.
  const previousVisit = useMemo(() => lastSeen(owner), [owner, reading]);
  const newIds = useMemo(() => changesSince(releases, previousVisit), [releases, previousVisit]);

  useEffect(() => {
    const sync = () => setSeen(lastSeen(owner));
    sync();
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [owner]);

  useEffect(() => {
    if (!reading || !owner) return;
    try { localStorage.setItem(seenKey(owner), latest); } catch { /* Optional indicator. */ }
    setSeen(latest);
  }, [owner, latest, reading]);

  useEffect(() => {
    const resume = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', refresh);
    return () => {
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', refresh);
    };
  }, [refresh]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timeout = setTimeout(() => controller.abort(), 6500);
    setStatus('checking');
    const url = (isNativeApp() ? 'https://florrie.ai' : '') + '/florrie-updates.json';
    async function check() {
      try {
        const response = await fetch(url, {
          credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
          redirect: 'error', signal: controller.signal,
        });
        if (!response.ok) throw new Error('Updates unavailable');
        const text = await response.text();
        if (text.length > 1000000) throw new Error('Invalid updates');
        const feed = JSON.parse(text);
        const next = readHistory(feed, APP_UPDATES);
        if (!next) throw new Error('Invalid updates');
        if (!active) return;
        setReleases(next);
        setStatus('ready');
        try { localStorage.setItem(cacheKey, JSON.stringify({ installed: installedKey, feed })); } catch { /* The list still works. */ }
      } catch {
        if (active) setStatus('offline');
      } finally { clearTimeout(timeout); }
    }
    check();
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [attempt]);

  return {
    releases, status, refresh, newIds, unread: !!owner && seen !== latest,
    newer: releases.some(day => day.changes.some(c => !bundledIds.has(c.id))),
  };
}
