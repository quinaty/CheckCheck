import React, { useEffect, useState } from 'react';
import SetupScreen from './components/SetupScreen';
import UnlockScreen from './components/UnlockScreen';
import Library from './components/Library';
import ConfirmDialog from './components/ConfirmDialog';

const api = window.api;

export default function App() {
  const [screen, setScreen] = useState('loading'); // loading | setup | unlock | library

  useEffect(() => {
    (async () => {
      const firstRun = await api.isFirstRun();
      if (firstRun) {
        setScreen('setup');
      } else {
        setScreen('unlock');
      }
    })();
  }, []);

  if (screen === 'loading') {
    return <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-dim)' }}>加载中…</div>;
  }

  if (screen === 'setup') {
    return <SetupScreen onDone={() => setScreen('library')} />;
  }

  if (screen === 'unlock') {
    return <UnlockScreen onUnlock={() => setScreen('library')} />;
  }

  return (
    <>
      <Library />
      <ConfirmDialog />
    </>
  );
}
