'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { toast } from 'sonner';
import type { AccountMember, Contact, Tag, ContactTag } from '@/types';
import { sanitizePhoneForMeta } from '@/lib/whatsapp/phone-utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Search,
  Plus,
  Upload,
  Download,
  Filter,
  ArrowUpDown,
  MoreHorizontal,
  Pencil,
  Trash2,
  Loader2,
  Users,
  ChevronLeft,
  ChevronRight,
  Tag as TagIcon,
  X,
  Building2,
  Mail,
  Phone,
  Check,
} from 'lucide-react';
import { getCachedAccountMembers } from '@/lib/auth/members-cache';
import { useCan } from '@/hooks/use-can';
import { GatedButton } from '@/components/ui/gated-button';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';

const ContactForm = dynamic(
  () => import('@/components/contacts/contact-form').then((m) => m.ContactForm),
  { ssr: false },
);
const ContactDetailView = dynamic(
  () => import('@/components/contacts/contact-detail-view').then((m) => m.ContactDetailView),
  { ssr: false },
);
const ImportModal = dynamic(
  () => import('@/components/contacts/import-modal').then((m) => m.ImportModal),
  { ssr: false },
);
const TagManager = dynamic(
  () => import('@/components/settings/tag-manager').then((m) => m.TagManager),
  { ssr: false },
);

interface ContactWithTags extends Contact {
  tags?: Tag[];
  assigned_agent_id?: string | null;
}

export default function ContactsPage() {
  const supabase = createClient();
  const canEdit = useCan('send-messages');
  const searchParams = useSearchParams();

  const queryTab = searchParams.get('tab');
  const [activeTab, setActiveTab] = useState<'contacts' | 'tags'>(() =>
    queryTab === 'tags' ? 'tags' : 'contacts'
  );
  const lastSyncedQueryTabRef = useRef<string | null>(queryTab);

  const [contacts, setContacts] = useState<ContactWithTags[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [totalCount, setTotalCount] = useState(0);

  // Filters & Sorting
  const [selectedTagId, setSelectedTagId] = useState<string>('all');
  const [selectedAgentId, setSelectedAgentId] = useState<string>('all');
  const [attributeFilter, setAttributeFilter] = useState<
    'all' | 'has_email' | 'has_company' | 'has_tags' | 'untagged'
  >('all');
  const [sortOption, setSortOption] = useState<'newest' | 'oldest' | 'name_asc'>('newest');
  const [exporting, setExporting] = useState(false);

  // Modals
  const [formOpen, setFormOpen] = useState(false);
  const [editContact, setEditContact] = useState<Contact | null>(null);
  const [editContactTags, setEditContactTags] = useState<ContactTag[]>([]);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailContactId, setDetailContactId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Contact | null>(null);
  const [deleting, setDeleting] = useState(false);

  // All tags for display
  const [tagsMap, setTagsMap] = useState<Record<string, Tag>>({});
  const [members, setMembers] = useState<AccountMember[]>([]);
  const [membersMap, setMembersMap] = useState<Record<string, AccountMember>>({});

  const fetchMembers = useCallback(async () => {
    const list = await getCachedAccountMembers();
    setMembers(list);
    const map: Record<string, AccountMember> = {};
    list.forEach((m) => (map[m.user_id] = m));
    setMembersMap(map);
  }, []);

  const fetchTags = useCallback(async () => {
    const { data } = await supabase.from('tags').select('*').order('name');
    if (data) {
      const map: Record<string, Tag> = {};
      data.forEach((t) => (map[t.id] = t));
      setTagsMap(map);
    }
  }, [supabase]);

  const fetchContacts = useCallback(async () => {
    setLoading(true);

    const from = page * pageSize;
    const to = from + pageSize - 1;

    let orderField = 'created_at';
    let ascending = false;
    if (sortOption === 'oldest') {
      ascending = true;
    } else if (sortOption === 'name_asc') {
      orderField = 'name';
      ascending = true;
    }

    let query = supabase
      .from('contacts')
      .select(
        (selectedTagId !== 'all' ? '*, contact_tags!inner(tag_id)' : '*') as '*',
        { count: 'exact' },
      )
      .order(orderField, { ascending, nullsFirst: false })
      .range(from, to);

    if (search.trim()) {
      const term = `%${search.trim()}%`;
      query = query.or(`name.ilike.${term},phone.ilike.${term},email.ilike.${term},company.ilike.${term}`);
    }

    // Filter by specific tag via inner join (scales to unlimited tagged contacts, avoids URL length limits)
    if (selectedTagId !== 'all') {
      query = query.eq('contact_tags.tag_id', selectedTagId);
    } else if (attributeFilter === 'has_tags' || attributeFilter === 'untagged') {
      const { data: allCt } = await supabase.from('contact_tags').select('contact_id');
      const allTaggedIds = Array.from(new Set(allCt?.map((r) => r.contact_id) ?? []));
      if (attributeFilter === 'has_tags') {
        if (allTaggedIds.length === 0) {
          setTotalCount(0);
          setContacts([]);
          setLoading(false);
          return;
        }
        query = query.in('id', allTaggedIds);
      } else if (attributeFilter === 'untagged' && allTaggedIds.length > 0) {
        query = query.not('id', 'in', `(${allTaggedIds.join(',')})`);
      }
    }

    // Attribute filters
    if (attributeFilter === 'has_email') {
      query = query.not('email', 'is', null).neq('email', '');
    } else if (attributeFilter === 'has_company') {
      query = query.not('company', 'is', null).neq('company', '');
    }

    // Assigned Staff filter
    if (selectedAgentId === 'unassigned') {
      const { data: assignedConvs } = await supabase
        .from('conversations')
        .select('contact_id')
        .not('assigned_agent_id', 'is', null);
      const assignedIds = Array.from(
        new Set(assignedConvs?.map((r) => r.contact_id).filter(Boolean) ?? []),
      );
      if (assignedIds.length > 0 && assignedIds.length <= 500) {
        query = query.not('id', 'in', `(${assignedIds.join(',')})`);
      }
    } else if (selectedAgentId !== 'all') {
      const { data: agentConvs } = await supabase
        .from('conversations')
        .select('contact_id')
        .eq('assigned_agent_id', selectedAgentId);
      const agentContactIds = Array.from(
        new Set(agentConvs?.map((r) => r.contact_id).filter(Boolean) ?? []),
      );
      if (agentContactIds.length === 0) {
        setTotalCount(0);
        setContacts([]);
        setLoading(false);
        return;
      }
      query = query.in('id', agentContactIds);
    }

    const { data, count, error } = await query;

    if (error) {
      toast.error('Failed to load contacts');
      setLoading(false);
      return;
    }

    setTotalCount(count ?? 0);

    if (!data || data.length === 0) {
      setContacts([]);
      setLoading(false);
      return;
    }

    // Fetch tags & assigned staff for these contacts
    const contactIds = data.map((c) => c.id);
    const [{ data: contactTags }, { data: contactConvs }] = await Promise.all([
      supabase
        .from('contact_tags')
        .select('contact_id, tag_id')
        .in('contact_id', contactIds),
      supabase
        .from('conversations')
        .select('contact_id, assigned_agent_id')
        .in('contact_id', contactIds),
    ]);

    const tagsByContact: Record<string, string[]> = {};
    contactTags?.forEach((ct) => {
      if (!tagsByContact[ct.contact_id]) tagsByContact[ct.contact_id] = [];
      tagsByContact[ct.contact_id].push(ct.tag_id);
    });

    const agentByContact: Record<string, string | null> = {};
    contactConvs?.forEach((conv) => {
      if (conv.assigned_agent_id) {
        agentByContact[conv.contact_id] = conv.assigned_agent_id;
      }
    });

    const enriched: ContactWithTags[] = data.map((c) => ({
      ...c,
      tags: (tagsByContact[c.id] ?? [])
        .map((tid) => tagsMap[tid])
        .filter(Boolean),
      assigned_agent_id: agentByContact[c.id] ?? null,
    }));

    // Deduplicate contacts by normalized phone so contacts with multiple tags or duplicate entries are never shown twice
    const seenByPhone = new Map<string, ContactWithTags>();
    for (const c of enriched) {
      const norm = sanitizePhoneForMeta(c.phone) || c.id;
      const existing = seenByPhone.get(norm);
      if (existing) {
        // Merge tags from duplicate row so all tags are displayed
        const existingTags = existing.tags ?? [];
        const existingTagIds = new Set(existingTags.map((t) => t.id));
        const contactTags = c.tags ?? [];
        for (const t of contactTags) {
          if (!existingTagIds.has(t.id)) {
            existingTags.push(t);
            existingTagIds.add(t.id);
          }
        }
        existing.tags = existingTags;
      } else {
        seenByPhone.set(norm, { ...c, tags: [...(c.tags ?? [])] });
      }
    }
    const deduped = Array.from(seenByPhone.values());

    setContacts(deduped);
    setLoading(false);
  }, [supabase, page, pageSize, search, selectedTagId, selectedAgentId, attributeFilter, sortOption, tagsMap]);

  useEffect(() => {
    fetchTags();
    void fetchMembers();
  }, [fetchTags, fetchMembers]);

  useEffect(() => {
    fetchContacts();
  }, [fetchContacts]);

  useEffect(() => {
    if (queryTab !== lastSyncedQueryTabRef.current) {
      lastSyncedQueryTabRef.current = queryTab;
      if (queryTab === 'tags' || queryTab === 'contacts') {
        setActiveTab(queryTab);
      }
    }
  }, [queryTab]);

  const onTabChange = (next: 'contacts' | 'tags') => {
    setActiveTab(next);
    lastSyncedQueryTabRef.current = next;
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', next);
      window.history.replaceState(null, '', url.toString());
    }
    if (next === 'contacts') {
      fetchTags();
      fetchContacts();
    }
  };

  function openAddForm() {
    setEditContact(null);
    setEditContactTags([]);
    setFormOpen(true);
  }

  async function openEditForm(contact: Contact) {
    const { data } = await supabase
      .from('contact_tags')
      .select('*')
      .eq('contact_id', contact.id);
    setEditContact(contact);
    setEditContactTags(data ?? []);
    setFormOpen(true);
  }

  function openDetail(contactId: string) {
    setDetailContactId(contactId);
    setDetailOpen(true);
  }

  function confirmDelete(contact: Contact) {
    setDeleteTarget(contact);
    setDeleteConfirmOpen(true);
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);

    const { error } = await supabase
      .from('contacts')
      .delete()
      .eq('id', deleteTarget.id);

    if (error) {
      toast.error('Failed to delete contact');
    } else {
      toast.success('Contact deleted');
      fetchContacts();
    }

    setDeleting(false);
    setDeleteConfirmOpen(false);
    setDeleteTarget(null);
  }

  // Client-side lightweight CSV Export
  async function handleExportCSV() {
    try {
      setExporting(true);
      toast.loading('Preparing CSV export...', { id: 'export-csv' });

      let orderField = 'created_at';
      let ascending = false;
      if (sortOption === 'oldest') {
        ascending = true;
      } else if (sortOption === 'name_asc') {
        orderField = 'name';
        ascending = true;
      }

      let query = supabase
        .from('contacts')
        .select(
          (selectedTagId !== 'all'
            ? 'id, name, phone, email, company, created_at, contact_tags!inner(tag_id)'
            : 'id, name, phone, email, company, created_at') as 'id, name, phone, email, company, created_at',
        )
        .order(orderField, { ascending, nullsFirst: false })
        .limit(5000);

      if (search.trim()) {
        const term = `%${search.trim()}%`;
        query = query.or(`name.ilike.${term},phone.ilike.${term},email.ilike.${term},company.ilike.${term}`);
      }

      if (selectedTagId !== 'all') {
        query = query.eq('contact_tags.tag_id', selectedTagId);
      } else if (attributeFilter === 'has_tags' || attributeFilter === 'untagged') {
        const { data: allCt } = await supabase.from('contact_tags').select('contact_id');
        const allTaggedIds = Array.from(new Set(allCt?.map((r) => r.contact_id) ?? []));
        if (attributeFilter === 'has_tags') {
          if (allTaggedIds.length === 0) {
            toast.dismiss('export-csv');
            toast.error('No contacts to export');
            setExporting(false);
            return;
          }
          query = query.in('id', allTaggedIds);
        } else if (attributeFilter === 'untagged' && allTaggedIds.length > 0) {
          query = query.not('id', 'in', `(${allTaggedIds.join(',')})`);
        }
      }

      if (attributeFilter === 'has_email') {
        query = query.not('email', 'is', null).neq('email', '');
      } else if (attributeFilter === 'has_company') {
        query = query.not('company', 'is', null).neq('company', '');
      }

      const { data: exportData, error } = await query;
      if (error || !exportData || exportData.length === 0) {
        toast.dismiss('export-csv');
        toast.error('No contacts found to export');
        setExporting(false);
        return;
      }

      // Fetch tags for exportData
      const contactIds = exportData.map((c) => c.id);
      const { data: contactTags } = await supabase
        .from('contact_tags')
        .select('contact_id, tag_id')
        .in('contact_id', contactIds);

      const tagsByContact: Record<string, string[]> = {};
      contactTags?.forEach((ct) => {
        if (!tagsByContact[ct.contact_id]) tagsByContact[ct.contact_id] = [];
        const tName = tagsMap[ct.tag_id]?.name;
        if (tName) tagsByContact[ct.contact_id].push(tName);
      });

      // Deduplicate export rows by normalized phone and merge tags
      const exportByPhone = new Map<string, { contact: typeof exportData[0]; tags: string[] }>();
      for (const c of exportData) {
        const norm = sanitizePhoneForMeta(c.phone) || c.id;
        const cTags = tagsByContact[c.id] ?? [];
        const existing = exportByPhone.get(norm);
        if (existing) {
          for (const t of cTags) {
            if (!existing.tags.includes(t)) existing.tags.push(t);
          }
        } else {
          exportByPhone.set(norm, { contact: c, tags: [...cTags] });
        }
      }

      const dedupedExport = Array.from(exportByPhone.values());
      const headers = ['Name', 'Phone', 'Email', 'Company', 'Tags', 'Created Date'];
      const rows = dedupedExport.map(({ contact: c, tags }) => {
        const cTags = tags.join('; ');
        return [
          `"${(c.name || '').replace(/"/g, '""')}"`,
          `"${(c.phone || '').replace(/"/g, '""')}"`,
          `"${(c.email || '').replace(/"/g, '""')}"`,
          `"${(c.company || '').replace(/"/g, '""')}"`,
          `"${cTags.replace(/"/g, '""')}"`,
          `"${new Date(c.created_at).toISOString().split('T')[0]}"`,
        ].join(',');
      });

      const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      const dateStr = new Date().toISOString().split('T')[0];
      link.setAttribute('download', `raleesbake-contacts-${dateStr}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      toast.dismiss('export-csv');
      toast.success(`Exported ${dedupedExport.length} contacts successfully!`);
    } catch (err) {
      console.error('Export error:', err);
      toast.dismiss('export-csv');
      toast.error('Failed to export contacts');
    } finally {
      setExporting(false);
    }
  }

  const totalPages = Math.ceil(totalCount / pageSize);
  const hasNext = page < totalPages - 1;
  const hasPrev = page > 0;
  const allTagList = Object.values(tagsMap);

  const hasActiveFilters =
    search.trim() !== '' ||
    selectedTagId !== 'all' ||
    selectedAgentId !== 'all' ||
    attributeFilter !== 'all' ||
    sortOption !== 'newest';

  const resetFilters = () => {
    setSearch('');
    setSelectedTagId('all');
    setSelectedAgentId('all');
    setAttributeFilter('all');
    setSortOption('newest');
    setPage(0);
  };

  const selectedTagName =
    selectedTagId === 'all'
      ? 'All Tags'
      : tagsMap[selectedTagId]?.name ?? 'Selected Tag';

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Top Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Contacts & Audience
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 font-medium mt-0.5">
            Manage your contact list and customer segmentation tags. {totalCount > 0 && `${totalCount} total contacts.`}
          </p>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={(v) => onTabChange(v as 'contacts' | 'tags')} className="w-full">
        <TabsList className="bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <TabsTrigger
            value="contacts"
            className="data-active:bg-white dark:data-active:bg-slate-800 data-active:text-slate-900 dark:data-active:text-primary text-slate-600 dark:text-slate-400"
          >
            <Users className="size-4 mr-2" />
            All Contacts
          </TabsTrigger>
          <TabsTrigger
            value="tags"
            className="data-active:bg-white dark:data-active:bg-slate-800 data-active:text-slate-900 dark:data-active:text-primary text-slate-600 dark:text-slate-400"
          >
            <TagIcon className="size-4 mr-2" />
            Manage Tags
          </TabsTrigger>
        </TabsList>

        <TabsContent value="contacts" className="space-y-4 sm:space-y-6 mt-4 sm:mt-6">
          <div className="flex justify-end items-center gap-1.5 sm:gap-2">
            {/* Export CSV Button */}
            <Button
              variant="outline"
              size="sm"
              onClick={handleExportCSV}
              disabled={exporting || loading || totalCount === 0}
              className="border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs sm:text-sm h-8 sm:h-9 rounded-xl shadow-xs"
              title="Export contacts as CSV"
            >
              {exporting ? (
                <Loader2 className="size-3.5 sm:size-4 animate-spin text-emerald-600 dark:text-primary" />
              ) : (
                <Download className="size-3.5 sm:size-4 text-emerald-600 dark:text-emerald-400" />
              )}
              <span className="ml-1.5 font-medium">Export</span>
            </Button>

            {/* Tags Manager Button */}
            <Button
              variant="outline"
              size="sm"
              onClick={() => onTabChange('tags')}
              className="border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs sm:text-sm h-8 sm:h-9 rounded-xl shadow-xs"
            >
              <TagIcon className="size-3.5 sm:size-4 text-slate-500 dark:text-slate-400" />
              <span className="ml-1.5 hidden xs:inline font-medium">Tags</span>
            </Button>

            {/* Import Contacts */}
            <GatedButton
              variant="outline"
              size="sm"
              canAct={canEdit}
              gateReason="add or import contacts"
              onClick={() => setImportOpen(true)}
              className="border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs sm:text-sm h-8 sm:h-9 rounded-xl shadow-xs"
            >
              <Upload className="size-3.5 sm:size-4 text-slate-500 dark:text-slate-400" />
              <span className="ml-1.5 hidden xs:inline font-medium">Import</span>
            </GatedButton>

            {/* Add Contact */}
            <GatedButton
              size="sm"
              canAct={canEdit}
              gateReason="add or import contacts"
              onClick={openAddForm}
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-medium text-xs sm:text-sm h-8 sm:h-9 rounded-xl shadow-xs dark:bg-primary dark:hover:bg-primary/90 dark:text-primary-foreground"
            >
              <Plus className="size-3.5 sm:size-4" />
              <span className="ml-1">Add Contact</span>
            </GatedButton>
          </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        {/* Search */}
        <div className="relative w-full sm:max-w-xs">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-slate-400 dark:text-slate-500" />
          <Input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(0);
            }}
            placeholder="Search name, phone, email..."
            className="pl-8 pr-8 bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 text-xs sm:text-sm h-9 rounded-xl shadow-xs"
          />
          {search && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setPage(0);
              }}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        {/* Filter Dropdowns */}
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {/* Tag Filter */}
          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                'inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-colors h-9 shadow-xs',
                selectedTagId !== 'all'
                  ? 'border-emerald-500/50 bg-emerald-50 dark:bg-primary/10 text-emerald-700 dark:text-primary font-semibold'
                  : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              )}
            >
              <TagIcon className="size-3.5" />
              <span className="truncate max-w-[120px]">{selectedTagName}</span>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 max-h-60 overflow-y-auto w-48 shadow-lg">
              <DropdownMenuItem
                onClick={() => {
                  setSelectedTagId('all');
                  setPage(0);
                }}
                className={cn('text-xs', selectedTagId === 'all' && 'text-emerald-600 dark:text-primary font-semibold')}
              >
                All Tags
                {selectedTagId === 'all' && <Check className="ml-auto size-3" />}
              </DropdownMenuItem>
              <DropdownMenuSeparator className="bg-slate-100 dark:bg-slate-800" />
              {allTagList.length === 0 ? (
                <div className="p-2 text-xs text-slate-400 text-center">No tags created</div>
              ) : (
                allTagList.map((tag) => (
                  <DropdownMenuItem
                    key={tag.id}
                    onClick={() => {
                      setSelectedTagId(tag.id);
                      setPage(0);
                    }}
                    className="text-xs flex items-center gap-2"
                  >
                    <span
                      className="size-2 rounded-full shrink-0"
                      style={{ backgroundColor: tag.color }}
                    />
                    <span className="truncate flex-1">{tag.name}</span>
                    {selectedTagId === tag.id && <Check className="ml-auto size-3 text-emerald-600 dark:text-primary" />}
                  </DropdownMenuItem>
                ))
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Attribute Filter */}
          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                'inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-colors h-9 shadow-xs',
                attributeFilter !== 'all'
                  ? 'border-emerald-500/50 bg-emerald-50 dark:bg-primary/10 text-emerald-700 dark:text-primary font-semibold'
                  : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              )}
            >
              <Filter className="size-3.5" />
              <span className="capitalize">
                {attributeFilter === 'all'
                  ? 'All Contacts'
                  : attributeFilter === 'has_email'
                  ? 'Has Email'
                  : attributeFilter === 'has_company'
                  ? 'Has Company'
                  : attributeFilter === 'has_tags'
                  ? 'Tagged'
                  : 'Untagged'}
              </span>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 w-44 shadow-lg">
              <DropdownMenuItem
                onClick={() => {
                  setAttributeFilter('all');
                  setPage(0);
                }}
                className={cn('text-xs', attributeFilter === 'all' && 'text-emerald-600 dark:text-primary font-semibold')}
              >
                All Contacts
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  setAttributeFilter('has_email');
                  setPage(0);
                }}
                className={cn('text-xs', attributeFilter === 'has_email' && 'text-emerald-600 dark:text-primary font-semibold')}
              >
                Has Email
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  setAttributeFilter('has_company');
                  setPage(0);
                }}
                className={cn('text-xs', attributeFilter === 'has_company' && 'text-emerald-600 dark:text-primary font-semibold')}
              >
                Has Company
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  setAttributeFilter('has_tags');
                  setPage(0);
                }}
                className={cn('text-xs', attributeFilter === 'has_tags' && 'text-emerald-600 dark:text-primary font-semibold')}
              >
                Tagged Only
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  setAttributeFilter('untagged');
                  setPage(0);
                }}
                className={cn('text-xs', attributeFilter === 'untagged' && 'text-emerald-600 dark:text-primary font-semibold')}
              >
                Untagged Only
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Staff Filter Dropdown */}
          {members.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-colors h-9 shadow-xs',
                  selectedAgentId !== 'all'
                    ? 'border-emerald-500/50 bg-emerald-50 dark:bg-primary/10 text-emerald-700 dark:text-primary font-semibold'
                    : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                )}
              >
                <Users className="size-3.5" />
                <span className="truncate max-w-[120px]">
                  {selectedAgentId === 'all'
                    ? 'All Staff'
                    : selectedAgentId === 'unassigned'
                    ? 'Unassigned'
                    : membersMap[selectedAgentId]?.full_name ||
                      membersMap[selectedAgentId]?.email ||
                      'Staff'}
                </span>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 max-h-60 overflow-y-auto w-52 shadow-lg">
                <DropdownMenuItem
                  onClick={() => {
                    setSelectedAgentId('all');
                    setPage(0);
                  }}
                  className={cn('text-xs', selectedAgentId === 'all' && 'text-emerald-600 dark:text-primary font-semibold')}
                >
                  All Staff
                  {selectedAgentId === 'all' && <Check className="ml-auto size-3" />}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    setSelectedAgentId('unassigned');
                    setPage(0);
                  }}
                  className={cn('text-xs', selectedAgentId === 'unassigned' && 'text-emerald-600 dark:text-primary font-semibold')}
                >
                  Unassigned
                  {selectedAgentId === 'unassigned' && <Check className="ml-auto size-3" />}
                </DropdownMenuItem>
                <DropdownMenuSeparator className="bg-slate-100 dark:bg-slate-800" />
                {members.map((m) => (
                  <DropdownMenuItem
                    key={m.user_id}
                    onClick={() => {
                      setSelectedAgentId(m.user_id);
                      setPage(0);
                    }}
                    className={cn('text-xs flex items-center justify-between gap-2', selectedAgentId === m.user_id && 'text-emerald-600 dark:text-primary font-semibold')}
                  >
                    <span className="truncate">{m.full_name || m.email || 'Unnamed'}</span>
                    {selectedAgentId === m.user_id && <Check className="ml-auto size-3 shrink-0" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {/* Sort Dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 h-9 shadow-xs">
              <ArrowUpDown className="size-3.5 text-slate-500" />
              <span>
                {sortOption === 'newest'
                  ? 'Newest'
                  : sortOption === 'oldest'
                  ? 'Oldest'
                  : 'Name A-Z'}
              </span>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 w-36 shadow-lg">
              <DropdownMenuItem
                onClick={() => {
                  setSortOption('newest');
                  setPage(0);
                }}
                className={cn('text-xs', sortOption === 'newest' && 'text-emerald-600 dark:text-primary font-semibold')}
              >
                Newest First
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  setSortOption('oldest');
                  setPage(0);
                }}
                className={cn('text-xs', sortOption === 'oldest' && 'text-emerald-600 dark:text-primary font-semibold')}
              >
                Oldest First
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  setSortOption('name_asc');
                  setPage(0);
                }}
                className={cn('text-xs', sortOption === 'name_asc' && 'text-emerald-600 dark:text-primary font-semibold')}
              >
                Name A-Z
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Clear Filter Button */}
          {hasActiveFilters && (
            <Button
              variant="ghost"
              size="sm"
              onClick={resetFilters}
              className="text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white h-9 px-2"
              title="Reset all filters"
            >
              <X className="size-3.5 mr-1" />
              Reset
            </Button>
          )}
        </div>
      </div>

      {/* DESKTOP TABLE VIEW (md+) */}
      <div className="hidden md:block rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900 shadow-sm">
        <Table>
          <TableHeader>
            <TableRow className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 hover:bg-slate-50/80 dark:hover:bg-slate-950/60">
              <TableHead className="text-slate-500 dark:text-slate-400 font-semibold text-[11px] uppercase tracking-wider py-3.5">Name</TableHead>
              <TableHead className="text-slate-500 dark:text-slate-400 font-semibold text-[11px] uppercase tracking-wider py-3.5">Phone</TableHead>
              <TableHead className="text-slate-500 dark:text-slate-400 font-semibold text-[11px] uppercase tracking-wider py-3.5">Email</TableHead>
              <TableHead className="text-slate-500 dark:text-slate-400 font-semibold text-[11px] uppercase tracking-wider py-3.5 hidden lg:table-cell">Company</TableHead>
              <TableHead className="text-slate-500 dark:text-slate-400 font-semibold text-[11px] uppercase tracking-wider py-3.5">Tags</TableHead>
              <TableHead className="text-slate-500 dark:text-slate-400 font-semibold text-[11px] uppercase tracking-wider py-3.5">Assigned Staff</TableHead>
              <TableHead className="text-slate-500 dark:text-slate-400 font-semibold text-[11px] uppercase tracking-wider py-3.5 hidden lg:table-cell">Created</TableHead>
              <TableHead className="text-slate-500 dark:text-slate-400 font-semibold text-[11px] uppercase tracking-wider py-3.5 w-12" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow className="border-slate-100 dark:border-slate-800">
                <TableCell colSpan={8} className="text-center py-14">
                  <div className="flex flex-col items-center gap-2.5">
                    <Loader2 className="size-6 animate-spin text-emerald-600 dark:text-primary" />
                    <p className="text-sm text-slate-500 font-medium">Loading contacts...</p>
                  </div>
                </TableCell>
              </TableRow>
            ) : contacts.length === 0 ? (
              <TableRow className="border-slate-100 dark:border-slate-800">
                <TableCell colSpan={8} className="text-center py-14">
                  <div className="flex flex-col items-center gap-2">
                    <Users className="size-8 text-slate-400 dark:text-slate-600 mb-1" />
                    <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
                      {hasActiveFilters
                        ? 'No contacts match your filters.'
                        : 'No contacts yet.'}
                    </p>
                    {hasActiveFilters ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={resetFilters}
                        className="mt-2.5 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs rounded-xl"
                      >
                        Clear Filters
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={openAddForm}
                        className="mt-2.5 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs rounded-xl"
                      >
                        <Plus className="size-3.5 mr-1" />
                        Add your first contact
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ) : (
              contacts.map((contact) => (
                <TableRow
                  key={contact.id}
                  className="border-b border-slate-100 dark:border-slate-800/80 hover:bg-emerald-50/40 dark:hover:bg-slate-800/50 cursor-pointer transition-colors last:border-b-0"
                  onClick={() => openDetail(contact.id)}
                >
                  <TableCell className="font-medium">
                    <div className="flex items-center gap-2.5">
                      <div className="flex size-8 items-center justify-center rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 text-xs font-bold shrink-0">
                        {(contact.name || contact.phone || 'U').charAt(0).toUpperCase()}
                      </div>
                      <span className="truncate max-w-[180px] text-slate-900 dark:text-white font-semibold text-sm">
                        {contact.name || <span className="text-slate-400 dark:text-slate-500 italic font-normal">Unnamed</span>}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="text-slate-700 dark:text-slate-300 font-mono text-xs">
                    {contact.phone}
                  </TableCell>
                  <TableCell className="text-slate-600 dark:text-slate-400 text-xs">
                    {contact.email || <span className="text-slate-300 dark:text-slate-600">-</span>}
                  </TableCell>
                  <TableCell className="text-slate-600 dark:text-slate-400 hidden lg:table-cell text-xs">
                    {contact.company || <span className="text-slate-300 dark:text-slate-600">-</span>}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1 max-w-[200px]">
                      {contact.tags && contact.tags.length > 0 ? (
                        contact.tags.slice(0, 3).map((tag) => (
                          <span
                            key={tag.id}
                            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium border border-slate-200 dark:border-slate-700/60 bg-slate-100/80 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 shadow-2xs"
                          >
                            <span
                              className="size-1.5 rounded-full shrink-0"
                              style={{ backgroundColor: tag.color }}
                            />
                            {tag.name}
                          </span>
                        ))
                      ) : (
                        <span className="text-slate-300 dark:text-slate-600 text-xs">-</span>
                      )}
                      {contact.tags && contact.tags.length > 3 && (
                        <span className="text-[10px] text-slate-500 self-center">
                          +{contact.tags.length - 3}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-xs">
                    {contact.assigned_agent_id ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                        {membersMap[contact.assigned_agent_id]?.full_name ||
                          membersMap[contact.assigned_agent_id]?.email ||
                          'Assigned'}
                      </span>
                    ) : (
                      <span className="text-slate-300 dark:text-slate-600">-</span>
                    )}
                  </TableCell>
                  <TableCell className="text-slate-500 dark:text-slate-500 text-xs hidden lg:table-cell font-medium">
                    {new Date(contact.created_at).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                    })}
                  </TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            className="text-slate-400 hover:text-slate-800 dark:hover:text-white"
                            onClick={(e) => e.stopPropagation()}
                          />
                        }
                      >
                        <MoreHorizontal className="size-4" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 shadow-lg">
                        <DropdownMenuItem
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditForm(contact);
                          }}
                          className="text-slate-700 dark:text-slate-200 focus:bg-slate-100 dark:focus:bg-slate-800 text-xs"
                        >
                          <Pencil className="size-3.5 mr-2 text-slate-500" />
                          Edit
                        </DropdownMenuItem>
                        <DropdownMenuSeparator className="bg-slate-100 dark:bg-slate-800" />
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={(e) => {
                            e.stopPropagation();
                            confirmDelete(contact);
                          }}
                          className="text-xs"
                        >
                          <Trash2 className="size-3.5 mr-2" />
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      {/* MOBILE CARD VIEW (< md) */}
      <div className="md:hidden space-y-2.5">
        {loading ? (
          <div className="flex flex-col items-center justify-center py-12 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs">
            <Loader2 className="size-6 animate-spin text-emerald-600 dark:text-primary" />
            <p className="text-sm text-slate-500 font-medium mt-2">Loading contacts...</p>
          </div>
        ) : contacts.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs text-center px-4">
            <Users className="size-8 text-slate-400 dark:text-slate-600 mb-2" />
            <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
              {hasActiveFilters
                ? 'No contacts match your filters.'
                : 'No contacts yet.'}
            </p>
            {hasActiveFilters ? (
              <Button
                variant="outline"
                size="sm"
                onClick={resetFilters}
                className="mt-3 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs rounded-xl"
              >
                Clear Filters
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={openAddForm}
                className="mt-3 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs rounded-xl"
              >
                <Plus className="size-3.5 mr-1" />
                Add contact
              </Button>
            )}
          </div>
        ) : (
          contacts.map((contact) => (
            <div
              key={contact.id}
              onClick={() => openDetail(contact.id)}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-2.5 shadow-xs transition-all active:scale-[0.99] cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <div className="flex size-9.5 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 text-xs font-bold">
                    {(contact.name || contact.phone || 'U').charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-900 dark:text-white leading-tight">
                      {contact.name || <span className="text-slate-400 dark:text-slate-500 italic font-normal">Unnamed</span>}
                    </p>
                    <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 font-mono mt-0.5">
                      <Phone className="size-3 text-emerald-600 dark:text-slate-400 shrink-0" />
                      <span className="truncate">{contact.phone}</span>
                    </div>
                  </div>
                </div>

                {/* 3-dots actions menu */}
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-slate-400 hover:text-slate-800 dark:hover:text-white shrink-0 size-8"
                        onClick={(e) => e.stopPropagation()}
                      />
                    }
                  >
                    <MoreHorizontal className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 shadow-lg">
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        openEditForm(contact);
                      }}
                      className="text-slate-700 dark:text-slate-200 focus:bg-slate-100 dark:focus:bg-slate-800 text-xs"
                    >
                      <Pencil className="size-3.5 mr-2 text-slate-500" />
                      Edit
                    </DropdownMenuItem>
                    <DropdownMenuSeparator className="bg-slate-100 dark:bg-slate-800" />
                    <DropdownMenuItem
                      variant="destructive"
                      onClick={(e) => {
                        e.stopPropagation();
                        confirmDelete(contact);
                      }}
                      className="text-xs"
                    >
                      <Trash2 className="size-3.5 mr-2" />
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {/* Assigned Staff (Mobile) */}
              {contact.assigned_agent_id && (
                <div className="flex items-center gap-1.5 text-[11px] text-emerald-700 dark:text-emerald-300 font-medium">
                  <Users className="size-3 shrink-0" />
                  <span>
                    Staff:{' '}
                    {membersMap[contact.assigned_agent_id]?.full_name ||
                      membersMap[contact.assigned_agent_id]?.email ||
                      'Assigned'}
                  </span>
                </div>
              )}

              {/* Tags Row */}
              {contact.tags && contact.tags.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {contact.tags.slice(0, 3).map((tag) => (
                    <span
                      key={tag.id}
                      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-medium border border-slate-200 dark:border-slate-700/60 bg-slate-100/80 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200"
                    >
                      <span
                        className="size-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: tag.color }}
                      />
                      {tag.name}
                    </span>
                  ))}
                  {contact.tags.length > 3 && (
                    <span className="text-[10px] text-slate-500 self-center">
                      +{contact.tags.length - 3}
                    </span>
                  )}
                </div>
              )}

              {/* Details Row: Email and Company */}
              {(contact.email || contact.company) && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400 pt-1.5 border-t border-slate-100 dark:border-slate-800/80">
                  {contact.email && (
                    <div className="flex items-center gap-1 truncate max-w-[180px]">
                      <Mail className="size-3 text-slate-400 shrink-0" />
                      <span className="truncate">{contact.email}</span>
                    </div>
                  )}
                  {contact.company && (
                    <div className="flex items-center gap-1 truncate max-w-[140px]">
                      <Building2 className="size-3 text-slate-400 shrink-0" />
                      <span className="truncate">{contact.company}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Pagination Controls */}
      {totalCount > 0 && (
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between pt-2">
          <div className="flex items-center justify-between sm:justify-start gap-3">
            <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">
              Showing <span className="font-semibold text-slate-900 dark:text-white">{page * pageSize + 1}</span>-
              <span className="font-semibold text-slate-900 dark:text-white">
                {Math.min((page + 1) * pageSize, totalCount)}
              </span>{' '}
              of <span className="font-semibold text-slate-900 dark:text-white">{totalCount}</span>
            </p>

            {/* Page Size Selector */}
            <DropdownMenu>
              <DropdownMenuTrigger className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-300 dark:border-slate-700 rounded-lg px-2 py-0.5 bg-white dark:bg-slate-900 shadow-2xs">
                <span>{pageSize} / page</span>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 w-24 shadow-lg">
                {[25, 50, 100].map((sz) => (
                  <DropdownMenuItem
                    key={sz}
                    onClick={() => {
                      setPageSize(sz);
                      setPage(0);
                    }}
                    className={cn('text-xs', pageSize === sz && 'text-emerald-600 dark:text-primary font-semibold')}
                  >
                    {sz} rows
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between sm:justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={!hasPrev}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                className="border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs h-8 px-2.5 rounded-xl shadow-xs disabled:opacity-30"
              >
                <ChevronLeft className="size-3.5 mr-1" />
                Prev
              </Button>
              <span className="text-xs text-slate-500 dark:text-slate-400 px-2 font-mono font-medium">
                {page + 1} / {totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={!hasNext}
                onClick={() => setPage((p) => p + 1)}
                className="border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs h-8 px-2.5 rounded-xl shadow-xs disabled:opacity-30"
              >
                Next
                <ChevronRight className="size-3.5 ml-1" />
              </Button>
            </div>
          )}
        </div>
      )}
        </TabsContent>

        <TabsContent value="tags" className="mt-4 sm:mt-6">
          {activeTab === 'tags' && (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-xs">
              <div className="mb-6">
                <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <TagIcon className="size-5 text-emerald-600 dark:text-primary" />
                  Tag Manager
                </h2>
                <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
                  Create, edit, and organize tags to label your contacts and segment broadcast audiences.
                </p>
              </div>
              <TagManager
                onTagsChanged={() => {
                  fetchTags();
                  fetchContacts();
                }}
              />
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* Contact Form Dialog */}
      <ContactForm
        open={formOpen}
        onOpenChange={setFormOpen}
        contact={editContact}
        contactTags={editContactTags}
        onSaved={() => {
          fetchContacts();
          fetchTags();
        }}
      />

      {/* Contact Detail Sheet */}
      <ContactDetailView
        open={detailOpen}
        onOpenChange={setDetailOpen}
        contactId={detailContactId}
        onUpdated={fetchContacts}
      />

      {/* Import Modal */}
      <ImportModal
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={() => {
          fetchContacts();
          fetchTags();
        }}
      />

      {/* Tag Manager Modal */}
      <Dialog
        open={tagManagerOpen}
        onOpenChange={(open) => {
          setTagManagerOpen(open);
          if (!open) {
            fetchTags();
            fetchContacts();
          }
        }}
      >
        <DialogContent className="bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-200 sm:max-w-2xl max-h-[85vh] overflow-y-auto shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-slate-900 dark:text-white font-bold">Manage Tags</DialogTitle>
            <DialogDescription className="text-slate-500 dark:text-slate-400">
              Create and manage tags to organize your contacts and broadcast audiences.
            </DialogDescription>
          </DialogHeader>
          <TagManager
            onTagsChanged={() => {
              fetchTags();
              fetchContacts();
            }}
          />
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <Dialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <DialogContent className="bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-200 sm:max-w-sm shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-slate-900 dark:text-white font-bold">Delete Contact</DialogTitle>
            <DialogDescription className="text-slate-500 dark:text-slate-400">
              Are you sure you want to delete{' '}
              <span className="text-slate-900 dark:text-slate-200 font-semibold">
                {deleteTarget?.name || deleteTarget?.phone}
              </span>
              ? This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="bg-slate-50 dark:bg-slate-900 border-t border-slate-100 dark:border-slate-800 pt-3">
            <Button
              variant="outline"
              onClick={() => setDeleteConfirmOpen(false)}
              className="border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleDelete}
              disabled={deleting}
              className="text-xs"
            >
              {deleting && <Loader2 className="size-4 animate-spin mr-1" />}
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
