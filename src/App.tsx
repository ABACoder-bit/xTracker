import { useAppStore } from './store/appStore';

export function App() {
  const appName = useAppStore((state) => state.appName);
  const status = useAppStore((state) => state.status);

  return (
    <main className="app-shell">
      <h1 className="app-title">{appName}</h1>
      <p className="app-subtitle">3D Life-Graph &amp; Task Compass</p>
      <span className="app-status">Foundation status: {status}</span>
    </main>
  );
}

export default App;
