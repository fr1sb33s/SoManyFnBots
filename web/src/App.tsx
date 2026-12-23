import { Link, Route, Routes } from 'react-router-dom';
import { Search } from 'lucide-react';
import { BrowserRouter } from 'react-router-dom';
import { Layout } from './components/Layout';
import { PocKeyGate } from './components/PocKeyGate';
import { MatchesProvider } from './lib/MatchesContext';
import { DashboardPage } from './pages/DashboardPage';
import { MatchPage } from './pages/MatchPage';
import { MatchesPage } from './pages/MatchesPage';

function NotFoundPage() {
  return (
    <div className="page">
      <div className="state-card">
        <div className="state-icon state-icon--muted" aria-hidden="true">
          <Search size={22} />
        </div>
        <h2>Page not found</h2>
        <p>That page does not exist in So Many Fn Bots.</p>
        <Link to="/" className="btn btn-primary">
          Back to dashboard
        </Link>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <PocKeyGate>
        <MatchesProvider>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<DashboardPage />} />
              <Route path="matches" element={<MatchesPage />} />
              <Route path="matches/:id" element={<MatchPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </MatchesProvider>
      </PocKeyGate>
    </BrowserRouter>
  );
}
