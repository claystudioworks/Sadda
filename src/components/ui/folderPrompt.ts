import type { ConfirmRequest } from './ConfirmDialog';

type RequestConfirm = (req: ConfirmRequest) => Promise<boolean>;

/**
 * Asks for a folder name before anything is created, so a stray click on
 * "New folder" no longer drops an empty "New Folder #N" into the library.
 * Resolves the trimmed name, or null when cancelled.
 */
export async function promptFolderName(
  requestConfirm: RequestConfirm,
  language: string,
  defaultValue = '',
): Promise<string | null> {
  const isAr = language === 'ar';
  let name = '';
  const ok = await requestConfirm({
    title: isAr ? 'مجلد جديد' : 'New folder',
    message: '',
    confirmLabel: isAr ? 'إنشاء' : 'Create',
    danger: false,
    icon: 'folder.badge.plus',
    input: {
      placeholder: isAr ? 'اسم المجلد' : 'Folder name',
      defaultValue,
      maxLength: 80,
      onValue: (v) => {
        name = v;
      },
    },
  });
  return ok && name ? name : null;
}
