import { useState } from "react";
import { FeedSource } from "@/lib/types";

export interface EditedSource {
  name: string;
  url: string;
  website: string;
}

interface EditSourceFormProps {
  source: FeedSource;
  busy: boolean;
  onSave: (edited: EditedSource) => Promise<boolean>;
  onClose: () => void;
}

// Changes a listing's name, feed URL and website in place. It stays open when
// the server refuses the change, so the owner can correct it.
export function EditSourceForm({ source, busy, onSave, onClose }: EditSourceFormProps) {
  const [name, setName] = useState(source.name);
  const [url, setUrl] = useState(source.url);
  const [website, setWebsite] = useState(source.website);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const saved = await onSave({ name, url, website: website || url });
    if (saved) onClose();
  }

  const input = "px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-sm";
  return (
    <form onSubmit={handleSubmit} aria-label={`Edit ${source.name}`} className="flex flex-col lg:flex-row gap-3 px-4 pb-3">
      <input type="text" aria-label="Roaster name" value={name} onChange={(e) => setName(e.target.value)} className={`flex-1 ${input}`} required />
      <input type="url" aria-label="Feed URL" value={url} onChange={(e) => setUrl(e.target.value)} className={`flex-[2] ${input}`} required />
      <input type="url" aria-label="Website" value={website} onChange={(e) => setWebsite(e.target.value)} className={`flex-1 ${input}`} />
      <div className="flex gap-3">
        <button type="submit" disabled={busy} className="px-4 py-2 rounded-lg bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 text-sm disabled:opacity-50">Save</button>
        <button type="button" onClick={onClose} className="px-4 py-2 text-sm text-gray-500 hover:text-gray-700 dark:hover:text-gray-300">Cancel</button>
      </div>
    </form>
  );
}
