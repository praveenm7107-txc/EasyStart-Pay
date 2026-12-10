import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThirdwebProvider } from 'thirdweb/react';
import { Toaster } from 'sonner';
import { AuthProvider } from './contexts/AuthContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { WalletProvider } from './contexts/WalletContext';
import { App } from './App';
import { SessionTracker } from './components/SessionTracker';
import './index.css';

const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false } } });
ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><QueryClientProvider client={queryClient}><ThirdwebProvider><BrowserRouter><ThemeProvider><AuthProvider><WalletProvider><SessionTracker/><App/><Toaster richColors position="top-right"/></WalletProvider></AuthProvider></ThemeProvider></BrowserRouter></ThirdwebProvider></QueryClientProvider></React.StrictMode>);
