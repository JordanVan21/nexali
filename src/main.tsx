import "./index.css";
import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import LandingPage from "./LandingPage";
import SignUp from "./pages/SignUp";
import SignIn from "./pages/SignIn";
import ForgotPassword from "./pages/ForgotPassword";
import ResetPassword from "./pages/ResetPassword";
import VerifyEmail from "./pages/VerifyEmail";
import Dashboard from "./pages/Dashboard";
import Transactions from "./pages/Transactions";
import Budgets from "./pages/Budgets";
import Reports from "./pages/Reports";
import Assistant from "./pages/Assistant";
import Profile from "./pages/Profile";
import Account from "./pages/Account";
import Settings from "./pages/Settings";
import Notifications from "./pages/Notifications";
import SplitExpenses from "./pages/SplitExpenses";
import Friends from "./pages/Friends";

import AppLayout from "./AppLayout";
import { AuthGate } from "./AuthGate";
import { supabase } from "./supabaseClient";
import { startAuthCacheSync } from "./lib/authCacheSync";
import { NativeBridge } from "./native/NativeBridge";

const queryClient = new QueryClient();

// SEC-19: drop the previous user's cached data whenever the session ends or
// changes, not only on the explicit Sign out button.
startAuthCacheSync(supabase.auth, queryClient);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <NativeBridge />
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/signup" element={<SignUp />} />
          <Route path="/signin" element={<SignIn />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route element={<AuthGate><AppLayout /></AuthGate>}>
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/transactions" element={<Transactions />} />
            <Route path="/budgets" element={<Budgets />} />
            <Route path="/reports" element={<Reports />} />
            <Route path="/assistant" element={<Assistant />} />
            {/* "/aura" is the product-name-matching alias for the Aura
                assistant; "/assistant" remains the canonical route (see the
                Part 2 nav report's routing decision) so this stays a plain
                redirect rather than a route migration. */}
            <Route path="/aura" element={<Navigate to="/assistant" replace />} />
            <Route path="/profile" element={<Profile />} />
            <Route path="/account" element={<Account />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/notifications" element={<Notifications />} />
            <Route path="/split" element={<SplitExpenses />} />
            <Route path="/friends" element={<Friends />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>
);
