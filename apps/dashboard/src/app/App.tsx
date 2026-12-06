import { lazy, type ComponentType } from 'react';
import { Route, Routes } from 'react-router-dom';
import { Layout } from '../components/Layout';

/**
 * Lazy-load a page's named export so each route ships as its own chunk — Recharts, for one,
 * only loads with the pages that draw charts. Layout renders the Suspense fallback.
 */
function lazyPage<K extends string, M extends Record<K, ComponentType>>(
  load: () => Promise<M>,
  name: K,
) {
  return lazy(() => load().then((module) => ({ default: module[name] })));
}

const GetStarted = lazyPage(() => import('../pages/GetStarted'), 'GetStarted');
const Playground = lazyPage(() => import('../pages/playground/Playground'), 'Playground');
const Compare = lazyPage(() => import('../pages/Compare'), 'Compare');
const Models = lazyPage(() => import('../pages/Models'), 'Models');
const ApiKeys = lazyPage(() => import('../pages/ApiKeys'), 'ApiKeys');
const Overview = lazyPage(() => import('../pages/Overview'), 'Overview');
const Usage = lazyPage(() => import('../pages/Usage'), 'Usage');
const Cost = lazyPage(() => import('../pages/Cost'), 'Cost');
const Logs = lazyPage(() => import('../pages/Logs'), 'Logs');
const Settings = lazyPage(() => import('../pages/settings/Settings'), 'Settings');
const Security = lazyPage(() => import('../pages/Security'), 'Security');
const Budgets = lazyPage(() => import('../pages/Budgets'), 'Budgets');
const Alerts = lazyPage(() => import('../pages/Alerts'), 'Alerts');
const Health = lazyPage(() => import('../pages/Health'), 'Health');
const Labs = lazyPage(() => import('../pages/Labs'), 'Labs');
const NotFound = lazyPage(() => import('../pages/NotFound'), 'NotFound');

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Overview />} />
        <Route path="start" element={<GetStarted />} />
        <Route path="playground" element={<Playground />} />
        <Route path="compare" element={<Compare />} />
        <Route path="models" element={<Models />} />
        <Route path="keys" element={<ApiKeys />} />
        <Route path="usage" element={<Usage />} />
        <Route path="cost" element={<Cost />} />
        <Route path="health" element={<Health />} />
        <Route path="security" element={<Security />} />
        <Route path="budgets" element={<Budgets />} />
        <Route path="alerts" element={<Alerts />} />
        <Route path="labs" element={<Labs />} />
        <Route path="logs" element={<Logs />} />
        <Route path="settings" element={<Settings />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
