import { useState, useEffect, useRef } from 'react';
import Spinner from '../components/Spinner';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useAppCtx } from '../App';
import { toast } from '../components/Toast';
import { isPiBrowser, createPiPayment, piWalletAddress } from '../lib/pi';
import { adsSupported, showRewardedAd } from '../lib/ads';
import { CONNECT_PACKAGES, APP_URL } from '../lib/constants';
import { getSupportUrl, getSupportEmail } from '../lib/connects';
import { apiFetch, getPayoutStatus } from '../lib/api';
import { t, currentLang, setLang, LANGUAGES, connectsLabel } from '../lib/i18n';
import { isDark, toggleTheme } from '../lib/theme';
import BadgeChip from '../components/BadgeChip';

export default function ProfilePage() {
  const { user, updateUser, logout } = useAppCtx();
  const nav = useNavigate();
  const [availability, setAvailability] = useState(true);
  const [buying, setBuying] = useState(false);
  const [langModal, setLangModal] = useState(false);
  const [piModal, setPiModal] = useState(false);
  const [connectsModal, setConnectsModal] = useState(false);
  const [dark, setDark] = useState(isDark());
  const [canWatchAd, setCanWatchAd] = useState(false);
  const [watchingAd, setWatchingAd] = useState(false);
  // balance_pi is money already earned, but it only reaches the user's Pi
  // wallet once Pi Network enables App-to-User payments for this app. Showing
  // the number with no explanation is how a working app looks like a scam to
  // whoever tries to withdraw first.
  const [payoutPending, setPayoutPending] = useState(false);
  const [walletInput, setWalletInput] = useState('');
  const [savingWallet, setSavingWallet] = useState(false);
  // True while the field holds the address Pi itself gave us, so the card can
  // say "this is your wallet, just tap" instead of asking for 56 characters.
  const [walletPrefilled, setWalletPrefilled] = useState(false);
  const walletTyped = useRef(false);   // never overwrite what the user typed
  const walletRequested = !!(user as any)?.wallet_requested_at;
  useEffect(() => {
    if (!walletRequested) return;
    let alive = true;
    const fill = (addr: string) => {
      if (!alive || !addr || walletTyped.current) return;
      setWalletInput(addr);
      setWalletPrefilled(true);
    };
    // Pi's address is usually on file already (looked up at login); only ask
    // Pi again when it isn't.
    const known = String((user as any)?.wallet_address || '').toUpperCase();
    if (/^G[A-Z2-7]{55}$/.test(known)) fill(known);
    else piWalletAddress().then(fill);
    return () => { alive = false; };
  }, [walletRequested]);

  // Only offer the ad if this Pi Browser actually has the ad network; older
  // builds don't, and a dead button is worse than no button.
  useEffect(() => { adsSupported().then(setCanWatchAd).catch(() => {}); }, []);

  useEffect(() => {
    getPayoutStatus()
      .then(r => setPayoutPending(r?.available === false && r?.reason === 'pending_pi_approval'))
      .catch(() => {});   // never let this break the profile
  }, []);

  // The adId is redeemed server-side — the client never decides the reward.
  const watchAdForConnect = async () => {
    setWatchingAd(true);
    try {
      const adId = await showRewardedAd();
      if (!adId) { toast(tr.adNotAvailable, 'info'); return; }
      const r = await apiFetch('/api/ads/reward', { method: 'POST', body: JSON.stringify({ adId }) });
      // The server's balance is the only one worth showing. The fallback used
      // to invent `connects + 1`, so a response that carried no balance left
      // the profile displaying a connect the server had not granted — until
      // the next reload silently took it away again.
      const granted = typeof r?.connects_added === 'number' ? r.connects_added : 0;
      if (typeof r?.balance_connects === 'number') updateUser({ balance_connects: r.balance_connects });
      else if (granted) updateUser({ balance_connects: connects + granted });
      toast(tr.adRewarded.replace('{n}', String(granted || 1)), 'success');
      setConnectsModal(false);
    } catch (e: any) {
      toast(e?.message || tr.adNotAvailable, 'error');
    } finally { setWatchingAd(false); }
  };

  const connects = user?.balance_connects ?? 0;
  const initial = (user?.username || '?')[0].toUpperCase();

  // navigator.clipboard needs a user gesture and is refused in some WebViews;
  // the textarea+execCommand path is what still works there.
  const copyText = async (text: string) => {
    try { await navigator.clipboard.writeText(text); return true; } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch { return false; }
  };

  // Installing to the home screen used to be withheld, because the icon opens
  // the default browser, where Pi.authenticate() never answers — the icon was a
  // dead end. The login screen now catches that and offers a way into Pi
  // Browser, so the icon is a shortcut rather than a trap.
  const [installPrompt, setInstallPrompt] = useState<any>(null);
  const [homeModal, setHomeModal] = useState(false);

  useEffect(() => {
    const onPrompt = (e: any) => {
      e.preventDefault();   // keep the browser's own banner from racing this row
      setInstallPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    // Once installed the row has nothing left to do.
    const onInstalled = () => setInstallPrompt(null);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const addToHome = async () => {
    // Pi Browser never fires beforeinstallprompt, and it is the only browser
    // most users ever open this in — so "no prompt" is the normal case, not an
    // error. Explain the manual route instead of doing nothing.
    if (!installPrompt) { setHomeModal(true); return; }
    try {
      await installPrompt.prompt();
      // The prompt is single-use — a second prompt() on the same event throws.
      setInstallPrompt(null);
    } catch { setInstallPrompt(null); }
  };

  // The share text tells the recipient to open the link in Pi Browser, which is
  // the only place it works.
  const shareApp = async () => {
    const text = `${tr.shareText}\n\n${tr.shareOpenIn} ${APP_URL}`;
    if (navigator.share) {
      try {
        // Deliberately no `url` field: share targets append it to `text`, and
        // `text` already ends with the link, so passing both sends it twice.
        await navigator.share({ title: 'Work Pro', text });
        return;
      } catch (e: any) {
        if (e?.name === 'AbortError') return;   // user dismissed the sheet
      }
    }
    const copied = await copyText(text);
    toast(copied ? tr.shareCopied : tr.shareFailed, copied ? 'success' : 'error');
  };

  const buyConnects = (qty: number, price: number) => {
    if (!isPiBrowser()) { setPiModal(true); return; }
    setBuying(true);
    try {
      createPiPayment(price, `Buy ${qty} Connects`, { type: 'connects', qty }, {
        onCompleted: () => {
          updateUser({ balance_connects: connects + qty });
          toast(t().connectsAdded.replace('{n}', String(qty)), 'success');
          setBuying(false);
        },
        onCancelled: () => setBuying(false),
        onError: (e: any) => { toast(e?.message || e?.toString() || 'Payment failed', 'error'); setBuying(false); },
      });
    } catch (e: any) {
      toast(e?.message || 'Payment failed', 'error');
      setBuying(false);
    }
  };

  if (!user) return null;

  const tr = t();
  const totalReviews = (user as any).total_reviews ?? 0;
  const balancePi = (user as any).balance_pi ?? '0.00';

  const rows = [
    ...(user?.role === 'admin' ? [{
      icon: ShieldIcon, bg: 'bg-red-100', ic: 'text-red-500',
      label: tr.admin, sub: tr.adminSub,
      right: <Chevron />, onClick: () => nav('/admin'),
    }] : []),
    {
      icon: ClockIcon, bg: 'bg-emerald-100', ic: 'text-emerald-600',
      label: tr.availability, sub: availability ? tr.availableForWork : tr.notAvailable,
      right: <Toggle on={availability} onChange={setAvailability} />,
    },
    {
      icon: SendIcon, bg: 'bg-blue-100', ic: 'text-blue-600',
      label: tr.customOffers,
      right: <span className="text-emerald-500 text-sm font-semibold">{tr.view} →</span>,
      onClick: () => nav('/my-jobs?tab=offers'),
    },
    {
      icon: SunIcon, bg: 'bg-amber-100', ic: 'text-amber-600',
      label: tr.lightMode,
      sub: dark ? tr.darkMode : tr.lightTheme,
      right: <Toggle on={!dark} onChange={() => setDark(toggleTheme())} />,
    },
    {
      icon: GlobeIcon, bg: 'bg-cyan-100', ic: 'text-cyan-600',
      label: tr.language,
      sub: LANGUAGES.find(l => l.code === currentLang())?.label || currentLang(),
      right: <Chevron />,
      onClick: () => setLangModal(true),
    },
    {
      icon: BriefcaseIcon, bg: 'bg-violet-100', ic: 'text-violet-600',
      label: tr.portfolio, right: <Chevron />,
      onClick: () => nav('/portfolio'),
    },
    {
      icon: ListIcon, bg: 'bg-indigo-100', ic: 'text-indigo-600',
      label: tr.myApplications, right: <Chevron />,
      onClick: () => nav('/my-jobs?tab=applied'),
    },
    {
      icon: ShareIcon, bg: 'bg-teal-100', ic: 'text-teal-600',
      label: tr.shareApp, sub: tr.shareAppSub, right: <Chevron />,
      onClick: shareApp,
    },
    // Absent unless the browser has offered installation — see addToHome above.
    // Always shown. It used to appear only when beforeinstallprompt had fired,
    // which never happens in Pi Browser — so the one place every user actually
    // opens the app was the one place the row was invisible. Where the browser
    // can install, tapping installs; everywhere else it explains how, and warns
    // that the icon opens the normal browser where signing in will not work.
    {
      icon: HomeIcon, bg: 'bg-emerald-100', ic: 'text-emerald-600',
      label: tr.addToHome, sub: tr.addToHomeSub, right: <Chevron />,
      onClick: addToHome,
    },
    {
      icon: HelpIcon, bg: 'bg-gray-100', ic: 'text-gray-600',
      label: tr.faq, right: <Chevron />,
      onClick: () => nav('/faq'),
    },
    // Only when an admin has configured one — a dead support row is worse than
    // none, since it is the row people reach for when something has gone wrong.
    //
    // The address is printed under the label and copied on tap; it is never
    // navigated to. Pi Browser usually has no mail app registered, so a mailto:
    // either does nothing or dumps the user on a Gmail sign-in page. The email
    // lives in its own setting because support_url is http(s)-only on both
    // write and read — a mailto: stored there is filtered out and the row
    // vanishes, and an address wrongly written as "https://name@gmail.com"
    // parses as host gmail.com, which is how tapping Support opened Gmail.
    ...(getSupportEmail() ? [{
      icon: HelpIcon, bg: 'bg-blue-100', ic: 'text-blue-600',
      label: tr.support, sub: getSupportEmail(),
      onClick: () => {
        navigator.clipboard?.writeText(getSupportEmail()).catch(() => {});
        toast(tr.supportEmailCopied, 'info');
      },
    }] : getSupportUrl() ? [{
      icon: HelpIcon, bg: 'bg-blue-100', ic: 'text-blue-600',
      label: tr.support, right: <Chevron />,
      onClick: () => window.open(getSupportUrl(), '_blank', 'noopener,noreferrer'),
    }] : []),
    {
      icon: ShieldIcon, bg: 'bg-gray-100', ic: 'text-gray-600',
      label: tr.terms, right: <Chevron />,
      onClick: () => window.location.assign('/terms-of-service.html'),
    },
    {
      icon: ShieldIcon, bg: 'bg-gray-100', ic: 'text-gray-600',
      label: tr.privacy, right: <Chevron />,
      onClick: () => window.location.assign('/privacy-policy.html'),
    },
    {
      icon: TrashIcon, bg: 'bg-orange-100', ic: 'text-orange-600',
      label: tr.clearCache, right: <Chevron />,
      onClick: () => {
        const token = localStorage.getItem('workpro_token');
        const u = localStorage.getItem('workpro_user');
        // Unsent writing is not cache. Someone clearing cached data does not
        // expect to lose the job post they are half way through.
        const drafts = Object.keys(localStorage)
          .filter(k => k.startsWith('workpro_draft_'))
          .map(k => [k, localStorage.getItem(k)] as const);
        localStorage.clear();
        for (const [k, v] of drafts) if (v != null) localStorage.setItem(k, v);
        if (token) localStorage.setItem('workpro_token', token);
        if (u) localStorage.setItem('workpro_user', u);
        toast(tr.cacheCleared, 'success');
      },
    },
  ];

  return (
    <div className="max-w-lg mx-auto pb-24 animate-fade-in bg-white dark:bg-slate-900 min-h-screen">

      {/* ── Profile card with gradient ── */}
      <div className="mx-4 mt-4 mb-4 bg-gradient-to-br from-emerald-50 to-teal-50 dark:from-slate-800 dark:to-slate-900 rounded-3xl p-5 shadow-sm border border-emerald-100 dark:border-slate-700">
        <div className="flex items-center gap-4 mb-4">
          <div className="w-20 h-20 rounded-full border-2 border-emerald-500 bg-emerald-100 dark:bg-emerald-900/40 flex items-center justify-center text-2xl font-bold text-emerald-600 dark:text-emerald-400 shrink-0 overflow-hidden shadow-md">
            {user.avatar ? <img src={user.avatar} className="w-full h-full object-cover" alt="" /> : initial}
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-2xl font-bold text-gray-900 dark:text-white truncate">{user.username}</h2>
            <div className="flex items-center gap-1.5 mt-0.5">
              <span className="w-2 h-2 bg-emerald-500 rounded-full" />
              <span className="text-sm text-gray-600 dark:text-slate-400">
                {user.role === 'admin' ? tr.roleAdmin : tr.roleFreelancer} · {availability ? tr.available : tr.notAvailableShort}
              </span>
            </div>
            <div className="flex items-center gap-1.5 mt-2 flex-wrap">
              {/* Dynamic badges from DB */}
              {((user as any).badges as string[] | undefined)?.map(b => (
                <BadgeChip key={b} badge={b} />
              ))}
              {/* Fallback if no badges yet */}
              {!((user as any).badges as string[] | undefined)?.length && (
                <BadgeChip badge="rising_talent" />
              )}
              {(user as any).kyc_verified && <BadgeChip badge="verified" />}
            </div>
          </div>
        </div>

        {/* Stats: 3 cards */}
        <div className="grid grid-cols-3 gap-3">
          <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm p-3 text-center">
            <p className="text-xs text-gray-400 dark:text-slate-500 mb-1">{tr.connects}</p>
            <p className="text-xl font-bold text-gray-900 dark:text-white">{connects}</p>
            <button
              onClick={() => setConnectsModal(true)}
              disabled={buying}
              className="mt-2 bg-emerald-500 text-white rounded-full px-4 py-1 text-xs font-semibold disabled:opacity-60 inline-flex items-center gap-1"
            >
              {buying && <span className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin" />}
              {tr.buy}
            </button>
          </div>
          <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm p-3 text-center">
            <p className="text-xs text-gray-400 dark:text-slate-500 mb-1">{tr.balance}</p>
            <p className="text-xl font-bold text-gray-900 dark:text-white">{balancePi}<span className="text-sm text-gray-400 dark:text-slate-500"> π</span></p>
            {!isPiBrowser() && <p className="text-[10px] text-gray-400 dark:text-slate-500 mt-1">{tr.piBrowser}</p>}
            {payoutPending && <p className="text-[10px] text-amber-600 dark:text-amber-500 mt-1 leading-tight">{tr.payoutPending}</p>}
          </div>
          {/* Tappable: the reviews people leave were written to the database
              and had nowhere to be read. */}
          <button
            onClick={() => nav('/reviews')}
            className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm p-3 text-center"
          >
            <p className="text-xs text-gray-400 dark:text-slate-500 mb-1">{tr.reviews}</p>
            <p className="text-xl font-bold text-gray-900 dark:text-white">{totalReviews}</p>
            <p className="text-[10px] text-amber-500 mt-1">{'★'.repeat(Math.min(5, Math.max(0, Math.round((user as any).rating ?? 0))))}</p>
          </button>
        </div>
      </div>

      {/* An admin asked where to send this person's money. Until Pi enables
          App-to-User payments, payouts are made by hand to this address. */}
      {(user as any).wallet_requested_at && (
        <div className="mx-4 mb-4 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-2xl p-4">
          <p className="text-sm font-bold text-gray-900 dark:text-white mb-1">💰 {tr.walletReqTitle}</p>
          <p className="text-xs text-gray-600 dark:text-slate-300 mb-3">{tr.walletReqBody.replace('{amount}', String(balancePi))}</p>
          <input
            value={walletInput}
            onChange={e => { walletTyped.current = true; setWalletPrefilled(false); setWalletInput(e.target.value.replace(/\s+/g, '').toUpperCase()); }}
            maxLength={56}
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            className="w-full bg-white dark:bg-slate-700 border border-gray-200 dark:border-slate-600 rounded-2xl px-4 py-3 text-xs font-mono mb-3 text-gray-900 dark:text-white focus:outline-none focus:border-amber-400"
            placeholder="G…"
          />
          {walletPrefilled && (
            <p className="text-xs text-emerald-700 dark:text-emerald-400 -mt-2 mb-3">{tr.walletFound}</p>
          )}
          <button
            onClick={async () => {
              const addr = walletInput.trim();
              if (!/^G[A-Z2-7]{55}$/.test(addr)) { toast(tr.walletInvalid, 'error'); return; }
              setSavingWallet(true);
              try {
                await apiFetch('/api/users/me/payout-wallet', { method: 'POST', body: JSON.stringify({ wallet_address: addr }) });
                updateUser({ wallet_requested_at: null, payout_wallet: addr } as any);
                setWalletInput('');
                toast(tr.walletSaved, 'success');
              } catch (e: any) { toast(e?.message || tr.walletInvalid, 'error'); }
              finally { setSavingWallet(false); }
            }}
            disabled={savingWallet || walletInput.length !== 56}
            className="w-full py-2.5 rounded-full bg-amber-500 text-white text-sm font-semibold disabled:opacity-50"
          >
            {tr.walletSend}
          </button>
        </div>
      )}

      {/* ── Settings rows ── */}
      <div className="mx-4 bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 shadow-sm overflow-hidden mb-4">
        {rows.map((r, i) => (
          <button
            key={r.label}
            onClick={r.onClick}
            className={`w-full flex items-center gap-3 px-4 py-3.5 text-left hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors ${
              i < rows.length - 1 ? 'border-b border-gray-50 dark:border-slate-700' : ''
            }`}
          >
            <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${r.bg}`}>
              <r.icon className={`w-5 h-5 ${r.ic}`} />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-gray-900 dark:text-white">{r.label}</p>
              {r.sub && <p className="text-xs text-gray-400 dark:text-slate-500">{r.sub}</p>}
            </div>
            {r.right}
          </button>
        ))}
      </div>

      {/* ── Logout ── */}
      <div className="mx-4 bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 shadow-sm overflow-hidden mb-4">
        <button
          onClick={logout}
          className="w-full flex items-center gap-3 px-4 py-3.5 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
        >
          <div className="w-10 h-10 rounded-full bg-red-100 dark:bg-red-900/40 flex items-center justify-center shrink-0">
            <LogOutIcon className="w-5 h-5 text-red-500" />
          </div>
          <span className="text-sm font-medium text-red-500">{tr.logout}</span>
        </button>
      </div>

      <div className="text-center px-4 pb-4">
        <p className="text-xs text-gray-400 dark:text-slate-600">Work Pro — Pi Network Freelance Marketplace</p>
      </div>

      {/* Language picker modal — rendered via portal to <body> so it escapes the
          page root's `animate-fade-in` transform, which would otherwise become the
          containing block for `position: fixed` and push the sheet off-screen. */}
      {langModal && createPortal(
        <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40" onClick={() => setLangModal(false)}>
          <div
            className="w-full max-w-lg bg-white dark:bg-slate-800 rounded-t-3xl pb-10 overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-gray-200 dark:bg-slate-600 rounded-full mx-auto mt-4 mb-4" />
            <h2 className="text-base font-bold text-gray-900 dark:text-white px-5 mb-3">{tr.language}</h2>
            <div className="max-h-80 overflow-y-auto">
              {LANGUAGES.map(lang => (
                <button
                  key={lang.code}
                  onClick={() => { setLangModal(false); setLang(lang.code); }}
                  className={`w-full flex items-center gap-3 px-5 py-3 transition-colors text-left ${
                    currentLang() === lang.code
                      ? 'bg-emerald-50 dark:bg-emerald-900/20'
                      : 'hover:bg-gray-50 dark:hover:bg-slate-700'
                  }`}
                >
                  <span className="text-xl">{lang.flag}</span>
                  <span className={`text-sm font-medium flex-1 ${currentLang() === lang.code ? 'text-emerald-600 dark:text-emerald-400' : 'text-gray-900 dark:text-white'}`}>
                    {lang.label}
                  </span>
                  {currentLang() === lang.code && (
                    <svg className="w-4 h-4 text-emerald-500 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <path d="M20 6L9 17l-5-5"/>
                    </svg>
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Connects purchase modal */}
      {connectsModal && createPortal(
        <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40" onClick={() => setConnectsModal(false)}>
          <div
            className="w-full max-w-lg bg-white dark:bg-slate-800 rounded-t-3xl pb-10 overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-gray-200 dark:bg-slate-600 rounded-full mx-auto mt-4 mb-4" />
            <h3 className="text-lg font-bold text-gray-900 dark:text-white text-center mb-4 px-4">
              {tr.buyConnects}
            </h3>
            <div className="px-4 space-y-3">
              {CONNECT_PACKAGES.map((pkg, idx) => (
                <button
                  key={idx}
                  onClick={() => { setConnectsModal(false); buyConnects(pkg.connects, pkg.price); }}
                  disabled={buying}
                  className="w-full flex items-center justify-between p-4 rounded-2xl bg-gray-50 dark:bg-slate-700 hover:bg-emerald-50 dark:hover:bg-emerald-900/20 transition-colors border border-gray-100 dark:border-slate-600 disabled:opacity-50"
                >
                  <div className="text-left">
                    <p className="text-lg font-bold text-gray-900 dark:text-white">{pkg.connects} {connectsLabel(pkg.connects)}</p>
                    {pkg.connects === 100 && (
                      <p className="text-sm text-gray-500 dark:text-slate-400">{tr.bestValue}</p>
                    )}
                  </div>
                  <div className="text-right">
                    <p className="text-xl font-bold text-emerald-600">{pkg.price}π</p>
                    {pkg.connects === 100 && (
                      <span className="text-xs bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full">{tr.popular}</span>
                    )}
                  </div>
                </button>
              ))}
              {canWatchAd && (
                <button
                  onClick={watchAdForConnect}
                  disabled={watchingAd}
                  className="w-full flex items-center justify-between p-4 rounded-2xl bg-amber-50 dark:bg-amber-900/20 hover:bg-amber-100 dark:hover:bg-amber-900/30 transition-colors border border-amber-200 dark:border-amber-800 disabled:opacity-50"
                >
                  <div className="text-left">
                    <p className="text-lg font-bold text-gray-900 dark:text-white">🎬 {tr.watchAd}</p>
                    <p className="text-sm text-gray-500 dark:text-slate-400">{tr.watchAdSub}</p>
                  </div>
                  <p className="text-xl font-bold text-amber-600">{watchingAd ? <Spinner /> : tr.free}</p>
                </button>
              )}
            </div>
            <button
              onClick={() => setConnectsModal(false)}
              className="w-full mt-4 mx-4 px-4 py-3 text-sm text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-white"
            >
              {tr.cancel}
            </button>
          </div>
        </div>,
        document.body
      )}

      {/* Open in Pi Browser modal */}
      {homeModal && createPortal(
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/50 px-6" onClick={() => setHomeModal(false)}>
          <div className="w-full max-w-xs bg-white dark:bg-slate-800 rounded-3xl p-6" onClick={e => e.stopPropagation()}>
            <div className="text-5xl mb-3 text-center">🏠</div>
            <h2 className="text-lg font-bold text-gray-900 dark:text-white mb-2 text-center">{tr.addToHome}</h2>
            <p className="text-sm text-gray-500 dark:text-slate-400 mb-3">{tr.addToHomeSteps}</p>
            {/* The honest caveat, not buried: the icon lands in the normal
                browser, and login there is impossible. */}
            <p className="text-xs mb-4 px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400">
              {tr.addToHomeWarn}
            </p>
            <p className="text-xs text-center text-gray-400 dark:text-slate-500 mb-4 break-all">{APP_URL}</p>
            <button
              onClick={async () => {
                const ok = await copyText(APP_URL);
                toast(ok ? tr.shareCopied : tr.shareFailed, ok ? 'success' : 'error');
              }}
              className="w-full min-h-11 leading-tight py-2 rounded-full bg-emerald-500 text-white font-semibold mb-2"
            >
              {tr.addToHomeCopy}
            </button>
            <button
              onClick={() => setHomeModal(false)}
              className="w-full min-h-11 leading-tight py-2 rounded-full bg-gray-100 dark:bg-slate-700 text-gray-700 dark:text-slate-200 font-semibold"
            >
              {tr.close}
            </button>
          </div>
        </div>,
        document.body
      )}

      {piModal && createPortal(
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/50 px-6" onClick={() => setPiModal(false)}>
          <div className="w-full max-w-xs bg-white dark:bg-slate-800 rounded-3xl p-6 text-center" onClick={e => e.stopPropagation()}>
            <div className="text-5xl mb-3">📱</div>
            <h2 className="text-lg font-bold text-gray-900 dark:text-white mb-2">{tr.piBrowser}</h2>
            <p className="text-sm text-gray-500 dark:text-slate-400 mb-5">
              {tr.openInPiBrowser}
            </p>
            <button
              onClick={() => setPiModal(false)}
              className="w-full min-h-11 leading-tight py-2 rounded-full bg-emerald-500 text-white font-semibold"
            >
              {tr.close}
            </button>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      onClick={e => { e.stopPropagation(); onChange(!on); }}
      className={`w-12 h-6 rounded-full relative transition-colors shrink-0 ${on ? 'bg-emerald-500' : 'bg-gray-300'}`}
    >
      <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${on ? 'left-[26px]' : 'left-0.5'}`} />
    </button>
  );
}
function Chevron() {
  return <svg className="w-4 h-4 text-gray-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 18l6-6-6-6"/></svg>;
}
function ClockIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>;
}
function SendIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>;
}
function SunIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>;
}
function GlobeIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>;
}
function BriefcaseIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/></svg>;
}
function ListIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>;
}
function ShareIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>;
}
function HomeIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 9.5 12 3l9 6.5V20a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M12 12v5M9.5 14.5 12 12l2.5 2.5"/></svg>;
}
function HelpIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>;
}
function ShieldIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>;
}
function TrashIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>;
}
function LogOutIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>;
}
