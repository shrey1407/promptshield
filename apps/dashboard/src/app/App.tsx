import { Route, Routes } from 'react-router-dom';
import { Layout } from '../components/Layout';
import { GetStarted } from '../pages/GetStarted';
import { Playground } from '../pages/Playground';
import { Compare } from '../pages/Compare';
import { Models } from '../pages/Models';
import { ApiKeys } from '../pages/ApiKeys';
import { Overview } from '../pages/Overview';
import { Usage } from '../pages/Usage';
import { Cost } from '../pages/Cost';
import { Logs } from '../pages/Logs';
import { Settings } from '../pages/Settings';
import { Security } from '../pages/Security';
import { Budgets } from '../pages/Budgets';
import { Alerts } from '../pages/Alerts';
import { Health } from '../pages/Health';
import { Labs } from '../pages/Labs';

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
      </Route>
    </Routes>
  );
}
