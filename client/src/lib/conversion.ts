import { useEffect, useRef } from 'react';
import { API_URL } from './constants';

function optedOut() {
  return navigator.doNotTrack === '1' || (navigator as Navigator & {globalPrivacyControl?: boolean}).globalPrivacyControl;
}

export function signupEntry() {
  if (optedOut()) return 'unknown';
  const entry = new URLSearchParams(location.search).get('entry');
  if (entry) return ['hero','nav','pricing','footer','redesign'].includes(entry) ? entry : 'unknown';
  return document.referrer.startsWith('https://sincerely-reimagined-ross.rossfindlayandco.chatgpt.site/') ? 'redesign' : 'direct';
}

type View = 'landing' | 'signup' | 'guided';
export function countEvent(kind: View | 'submit' | 'error' | 'verify_prompt' | 'resend' | 'google' | 'azure') {
  if (optedOut()) return;
  const placement = kind === 'guided' ? 'unknown' : signupEntry();
  void fetch(API_URL.replace(/\/v1\/?$/, '') + '/platform/conversion', {
    method: 'POST', keepalive: true, credentials: 'omit', referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, placement }),
  }).catch(() => {}); // Measurement must never block authentication.
}

export function useJourneyView(kind: View) {
  const recorded = useRef(false);
  useEffect(() => {
    if (!recorded.current) countEvent(kind);
    recorded.current = true;
  }, [kind]);
}
