'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useState, useEffect, useRef } from 'react';
import {
  Settings,
  User,
  Palette,
  UsersRound,
  Database,
  Bot,
} from 'lucide-react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { WhatsAppConfig } from '@/components/settings/whatsapp-config';
import { ProfileForm } from '@/components/settings/profile-form';
import { PasswordForm } from '@/components/settings/password-form';
import { SessionsCard } from '@/components/settings/sessions-card';
import { AppearancePanel } from '@/components/settings/appearance-panel';
import { MembersTab } from '@/components/settings/members-tab';
import { DataRetentionTab } from '@/components/settings/data-retention-tab';
import { AiSettingsTab } from '@/components/settings/ai-settings-tab';

const TAB_VALUES = [
  'profile',
  'members',
  'whatsapp',
  'ai',
  'data',
  'appearance',
] as const;
type TabValue = (typeof TAB_VALUES)[number];

function isTabValue(v: string | null): v is TabValue {
  return !!v && (TAB_VALUES as readonly string[]).includes(v);
}

export default function SettingsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const queryTab = searchParams.get('tab');
  const [tab, setTab] = useState<TabValue>(() =>
    isTabValue(queryTab) ? queryTab : 'profile'
  );

  // Track the last known queryTab so we only sync when the URL actually changes from external navigation
  const lastSyncedQueryTabRef = useRef<string | null>(queryTab);

  useEffect(() => {
    // Backward compatibility redirects if user visits old tab bookmarks
    if (queryTab === 'replies' || queryTab === 'quick_replies') {
      router.replace('/automations?tab=replies');
      return;
    }
    if (queryTab === 'tags') {
      router.replace('/contacts?tab=tags');
      return;
    }
    if (queryTab === 'templates') {
      router.replace('/broadcasts?tab=templates');
      return;
    }

    if (queryTab !== lastSyncedQueryTabRef.current) {
      lastSyncedQueryTabRef.current = queryTab;
      if (isTabValue(queryTab) && queryTab !== tab) {
        setTab(queryTab);
      }
    }
  }, [queryTab, tab, router]);

  // Keep active tab visible in horizontal scroll on mobile
  useEffect(() => {
    const el = document.querySelector(`[data-slot="tabs-trigger"][data-value="${tab}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  }, [tab]);

  const onChange = (next: TabValue) => {
    setTab(next);
    lastSyncedQueryTabRef.current = next;

    // Use replaceState for instant UI responsiveness without router blocking
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', next);
      window.history.replaceState(null, '', url.toString());
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Settings</h1>
        <p className="text-sm text-slate-400 mt-1">
          Manage your profile, team & staff members, WhatsApp® integration, and system preferences.
        </p>
      </div>

      <Tabs value={tab} onValueChange={(v) => onChange(v as TabValue)} className="w-full">
        <div className="w-full overflow-x-auto pb-1.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <TabsList className="bg-slate-900 border border-slate-700 inline-flex w-max min-w-full justify-start">
            <TabsTrigger
              value="profile"
              className="data-active:bg-slate-800 data-active:text-primary text-slate-400"
            >
              <User className="size-4" />
              Profile
            </TabsTrigger>
            <TabsTrigger
              value="members"
              className="data-active:bg-slate-800 data-active:text-primary text-slate-400"
            >
              <UsersRound className="size-4" />
              Members
            </TabsTrigger>
            <TabsTrigger
              value="whatsapp"
              className="data-active:bg-slate-800 data-active:text-primary text-slate-400"
            >
              <Settings className="size-4" />
              WhatsApp Config
            </TabsTrigger>
            <TabsTrigger
              value="ai"
              className="data-active:bg-slate-800 data-active:text-primary text-slate-400"
            >
              <Bot className="size-4" />
              AI Agent
            </TabsTrigger>
            <TabsTrigger
              value="data"
              className="data-active:bg-slate-800 data-active:text-primary text-slate-400"
            >
              <Database className="size-4" />
              Data Retention
            </TabsTrigger>
            <TabsTrigger
              value="appearance"
              className="data-active:bg-slate-800 data-active:text-primary text-slate-400"
            >
              <Palette className="size-4" />
              Appearance
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="profile" className="space-y-6">
          {tab === 'profile' && (
            <>
              <ProfileForm />
              <PasswordForm />
              <SessionsCard />
            </>
          )}
        </TabsContent>

        <TabsContent value="members">
          {tab === 'members' && <MembersTab />}
        </TabsContent>

        <TabsContent value="whatsapp">
          {tab === 'whatsapp' && <WhatsAppConfig />}
        </TabsContent>

        <TabsContent value="ai">
          {tab === 'ai' && <AiSettingsTab />}
        </TabsContent>

        <TabsContent value="data">
          {tab === 'data' && <DataRetentionTab />}
        </TabsContent>

        <TabsContent value="appearance">
          {tab === 'appearance' && <AppearancePanel />}
        </TabsContent>
      </Tabs>
    </div>
  );
}
