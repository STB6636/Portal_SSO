// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersonnelDirectoryItem } from '@/types/domain.types';

const {
  mockMaybeSingle,
  mockSelect,
  mockEq,
  mockUpdate,
  mockFrom,
  mockShowToast,
  mockConfirmDialog,
  mockUploadToGoogleDrive,
  mockDeleteFromGoogleDrive,
  mockReadFileAsDataUrl,
} = vi.hoisted(() => {
  const mockMaybeSingle = vi.fn();
  const mockSelect = vi.fn(() => ({ maybeSingle: mockMaybeSingle }));
  const mockEq = vi.fn(() => ({ select: mockSelect }));
  const mockUpdate = vi.fn(() => ({ eq: mockEq }));
  const mockFrom = vi.fn(() => ({ update: mockUpdate }));
  return {
    mockMaybeSingle,
    mockSelect,
    mockEq,
    mockUpdate,
    mockFrom,
    mockShowToast: vi.fn(),
    mockConfirmDialog: vi.fn(),
    mockUploadToGoogleDrive: vi.fn(),
    mockDeleteFromGoogleDrive: vi.fn(),
    mockReadFileAsDataUrl: vi.fn(),
  };
});

vi.mock('@/lib/supabaseClient', () => ({
  supabase: {
    from: mockFrom,
  },
  invokeEdgeFunction: vi.fn(),
}));

vi.mock('@/services/driveStorageService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/driveStorageService')>();
  return {
    ...actual,
    uploadToGoogleDrive: (...args: unknown[]) => mockUploadToGoogleDrive(...args),
    deleteFromGoogleDrive: (...args: unknown[]) => mockDeleteFromGoogleDrive(...args),
    readFileAsDataUrl: (...args: unknown[]) => mockReadFileAsDataUrl(...args),
    fetchDriveImageAsDataUrl: vi.fn(),
  };
});

vi.mock('@/contexts/SettingsContext', () => ({
  useSettings: () => ({
    settings: {
      google_drive_script_url: 'https://script.google.com/macros/s/test/exec',
      google_drive_signature_folder_id: 'sig-folder-id',
    },
  }),
}));

vi.mock('@/hooks/useScopedPermissions', () => ({
  useScopedPermissions: () => ({ isSuperAdmin: true }),
}));

vi.mock('@/stores/useUiStore', () => ({
  useUiStore: (selector: (s: { showToast: typeof mockShowToast }) => unknown) =>
    selector({ showToast: mockShowToast }),
}));

vi.mock('@/stores/useConfirmStore', () => ({
  confirmDialog: (...args: unknown[]) => mockConfirmDialog(...args),
}));

vi.mock('@/components/common/DriveImage', () => ({
  DriveImage: ({ src, alt }: { src: string; alt: string }) => (
    <img data-testid="mock-drive-image" src={src} alt={alt} />
  ),
}));

vi.mock('@/components/common/SignatureCropModal', () => ({
  SignatureCropModal: (props: {
    open: boolean;
    file: File | null;
    initialRemoveWhiteBg?: boolean;
    onCancel: () => void;
    onConfirm: (processedFile: File) => void | Promise<void>;
  }) =>
    props.open ? (
      <div data-testid="mock-signature-crop-modal">
        <span data-testid="mock-crop-file-name">{props.file?.name ?? ''}</span>
        <span data-testid="mock-crop-remove-bg">{String(props.initialRemoveWhiteBg)}</span>
        <button
          type="button"
          data-testid="mock-crop-confirm-btn"
          onClick={() => {
            if (props.file) void props.onConfirm(props.file);
          }}
        >
          ยืนยันครอป
        </button>
      </div>
    ) : null,
}));

import { personnelService } from '@/services/personnelService';
import { SignaturePadUploader } from '@/components/common/SignaturePadUploader';
import { AdminSignatureModal } from '@/components/admin/AdminSignatureModal';

function makeMockPerson(overrides: Partial<PersonnelDirectoryItem> = {}): PersonnelDirectoryItem {
  return {
    id: 'person-001',
    cid: '1100100123456',
    prefix_id: 'pref-1',
    prefix_name: 'นาย',
    noble_or_rank_title: null,
    first_name: 'สมชาย',
    last_name: 'ใจดี',
    full_name: 'นายสมชาย ใจดี',
    gender_id: null,
    gender_name: null,
    birth_date: null,
    phone_number: '0812345678',
    email: 'somchai@example.go.th',
    photo_path: null,
    signature_path: null,
    status_id: 'st-1',
    status_name: 'ปฏิบัติราชการ',
    status_color: '#00744B',
    allows_account_provision: true,
    employment_type_id: null,
    employment_type_name: null,
    position_type_id: null,
    position_type_name: null,
    position_id: null,
    position_name: 'นักวิชาการคอมพิวเตอร์',
    position_level_id: null,
    position_level_name: 'ชำนาญการ',
    position_display: 'นักวิชาการคอมพิวเตอร์ชำนาญการ',
    position_number: '001',
    secondary_position: null,
    acting_position: null,
    bureau_id: 'b-1',
    bureau_name: 'สำนักปลัด',
    office_id: 'o-1',
    office_name: 'สำนักงานดิจิทัล',
    department_id: 'd-1',
    department_name: 'กลุ่มงานพัฒนาระบบ',
    division_id: null,
    division_name: null,
    approval_tier_id: null,
    approval_tier_name: null,
    start_service_date: null,
    start_service_year_be: null,
    initial_position: null,
    initial_salary: null,
    current_salary: null,
    disciplinary_flag: false,
    disciplinary_note: null,
    has_user_account: true,
    user_id: 'u-1',
    user_role: 'USER',
    user_status: 'ACTIVE',
    ...overrides,
  };
}

function triggerFileInput(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, 'files', {
    value: [file],
    configurable: true,
  });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('personnelService.updatePersonnelSignature', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('updates signature_path to trimmed URL when authorized', async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: 'person-001' }, error: null });

    await personnelService.updatePersonnelSignature(
      'person-001',
      '  https://drive.google.com/file/d/sig123/view  '
    );

    expect(mockFrom).toHaveBeenCalledWith('personnel');
    expect(mockUpdate).toHaveBeenCalledWith({
      signature_path: 'https://drive.google.com/file/d/sig123/view',
    });
    expect(mockEq).toHaveBeenCalledWith('id', 'person-001');
    expect(mockSelect).toHaveBeenCalledWith('id');
  });

  it('updates signature_path to null when deleting or given whitespace', async () => {
    mockMaybeSingle
      .mockResolvedValueOnce({ data: { id: 'person-001' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'person-001' }, error: null });

    await personnelService.updatePersonnelSignature('person-001', null);
    expect(mockUpdate).toHaveBeenNthCalledWith(1, { signature_path: null });

    await personnelService.updatePersonnelSignature('person-001', '   ');
    expect(mockUpdate).toHaveBeenNthCalledWith(2, { signature_path: null });
  });

  it('throws Thai access-denied error when scoped RLS returns data: null, error: null', async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });

    await expect(
      personnelService.updatePersonnelSignature(
        'person-out-of-scope',
        'https://drive.google.com/file/d/sig123/view'
      )
    ).rejects.toThrow('ไม่มีสิทธิ์แก้ไขลายเซ็นของบุคลากรท่านนี้ หรือไม่พบข้อมูลบุคลากรในขอบเขตที่ดูแล');
  });

  it('throws database error message when Supabase returns error', async () => {
    mockMaybeSingle.mockResolvedValueOnce({
      data: null,
      error: { message: 'permission denied for table personnel' },
    });

    await expect(
      personnelService.updatePersonnelSignature('person-001', 'https://example.com/sig.png')
    ).rejects.toThrow('permission denied for table personnel');
  });
});

describe('SignaturePadUploader (camera capture & confirmBeforeRemove)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('renders camera capture input (capture="environment") in empty state and opens crop modal on camera photo', () => {
    act(() => {
      root.render(<SignaturePadUploader value={null} onUploaded={vi.fn()} />);
    });

    const cameraInput = container.querySelector(
      'input[type="file"][capture="environment"]'
    ) as HTMLInputElement | null;
    expect(cameraInput).not.toBeNull();
    expect(cameraInput?.getAttribute('accept')).toBe('image/*');

    // Simulate mobile camera file with empty MIME type
    const cameraFile = new File(['dummy'], 'camera_sig.heic', { type: '' });
    act(() => {
      triggerFileInput(cameraInput!, cameraFile);
    });

    expect(container.querySelector('[data-testid="mock-signature-crop-modal"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="mock-crop-file-name"]')?.textContent).toBe(
      'camera_sig.heic'
    );
    expect(container.querySelector('[data-testid="mock-crop-remove-bg"]')?.textContent).toBe(
      'true'
    );
  });

  it('renders camera capture input (capture="environment") in populated state and rejects non-image MIME', () => {
    act(() => {
      root.render(
        <SignaturePadUploader
          value="https://drive.google.com/file/d/existing123/view"
          onUploaded={vi.fn()}
        />
      );
    });

    const cameraInput = container.querySelector(
      'input[type="file"][capture="environment"]'
    ) as HTMLInputElement | null;
    expect(cameraInput).not.toBeNull();

    const pdfFile = new File(['pdf'], 'doc.pdf', { type: 'application/pdf' });
    act(() => {
      triggerFileInput(cameraInput!, pdfFile);
    });

    expect(mockShowToast).toHaveBeenCalledWith(
      'รองรับเฉพาะไฟล์รูปภาพ PNG, JPG หรือ WebP เท่านั้น',
      'error'
    );
    expect(container.querySelector('[data-testid="mock-signature-crop-modal"]')).toBeNull();
  });

  it('calls confirmDialog when confirmBeforeRemove=true and aborts removal if user cancels', async () => {
    const onRemove = vi.fn();
    mockConfirmDialog.mockResolvedValueOnce(false);

    act(() => {
      root.render(
        <SignaturePadUploader
          value="https://drive.google.com/file/d/existing123/view"
          signerName="นายสมชาย ใจดี"
          confirmBeforeRemove={true}
          onUploaded={vi.fn()}
          onRemove={onRemove}
        />
      );
    });

    const removeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('ลบลายเซ็น')
    );
    expect(removeBtn).not.toBeNull();

    await act(async () => {
      removeBtn!.click();
    });

    expect(mockConfirmDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'ยืนยันการลบลายเซ็น',
        confirmText: 'ลบลายเซ็น',
        variant: 'danger',
      })
    );
    expect(onRemove).not.toHaveBeenCalled();
    expect(mockDeleteFromGoogleDrive).not.toHaveBeenCalled();
  });

  it('proceeds with removal when confirmBeforeRemove=true and user confirms', async () => {
    const onRemove = vi.fn().mockResolvedValue(undefined);
    mockConfirmDialog.mockResolvedValueOnce(true);

    act(() => {
      root.render(
        <SignaturePadUploader
          value="https://drive.google.com/file/d/existing123/view"
          signerName="นายสมชาย ใจดี"
          confirmBeforeRemove={true}
          deferDriveDelete={false}
          onUploaded={vi.fn()}
          onRemove={onRemove}
        />
      );
    });

    const removeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('ลบลายเซ็น')
    );
    await act(async () => {
      removeBtn!.click();
    });

    expect(mockConfirmDialog).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(mockDeleteFromGoogleDrive).toHaveBeenCalledWith(
      expect.objectContaining({
        fileUrlOrId: 'https://drive.google.com/file/d/existing123/view',
        category: 'signature',
      })
    );
  });
});

describe('AdminSignatureModal (full Create/Read/Update/Delete flow)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('shows personnel info, transitions ยังไม่มีลายเซ็น -> มีลายเซ็นแล้ว on upload -> ยังไม่มีลายเซ็น on delete', async () => {
    const person = makeMockPerson({ signature_path: null });
    const onClose = vi.fn();
    const onUpdated = vi.fn();

    mockReadFileAsDataUrl.mockResolvedValue('data:image/png;base64,ZmFrZQ==');
    mockUploadToGoogleDrive.mockResolvedValue({
      url: 'https://drive.google.com/file/d/newSig999/view',
      fileId: 'newSig999',
    });
    mockMaybeSingle
      .mockResolvedValueOnce({ data: { id: person.id }, error: null })
      .mockResolvedValueOnce({ data: { id: person.id }, error: null });
    mockConfirmDialog.mockResolvedValueOnce(true);

    act(() => {
      root.render(
        <AdminSignatureModal
          open={true}
          person={person}
          onClose={onClose}
          onUpdated={onUpdated}
        />
      );
    });

    // Initial state: shows personnel identity & "ยังไม่มีลายเซ็น"
    expect(container.textContent).toContain('นายสมชาย ใจดี');
    expect(container.textContent).toContain('นักวิชาการคอมพิวเตอร์ชำนาญการ');
    expect(container.textContent).toContain('ยังไม่มีลายเซ็น');

    // Step 1: Upload signature via file input -> confirm crop modal
    const fileInput = container.querySelector(
      'input[type="file"][accept="image/png,image/jpeg,image/webp"]'
    ) as HTMLInputElement | null;
    expect(fileInput).not.toBeNull();

    const sigFile = new File(['png-bytes'], 'sig.png', { type: 'image/png' });
    act(() => {
      triggerFileInput(fileInput!, sigFile);
    });

    const confirmCropBtn = container.querySelector(
      '[data-testid="mock-crop-confirm-btn"]'
    ) as HTMLButtonElement | null;
    expect(confirmCropBtn).not.toBeNull();

    await act(async () => {
      confirmCropBtn!.click();
    });

    expect(mockUpdate).toHaveBeenCalledWith({
      signature_path: 'https://drive.google.com/file/d/newSig999/view',
    });
    expect(onUpdated).toHaveBeenCalledWith('https://drive.google.com/file/d/newSig999/view');
    expect(container.textContent).toContain('มีลายเซ็นแล้ว');

    // Step 2: Delete signature -> confirmDialog -> updates DB to null & badge returns to ยังไม่มีลายเซ็น
    const deleteBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('ลบลายเซ็น')
    );
    expect(deleteBtn).not.toBeNull();

    await act(async () => {
      deleteBtn!.click();
    });

    expect(mockConfirmDialog).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith({ signature_path: null });
    expect(onUpdated).toHaveBeenCalledWith(null);
    expect(container.textContent).toContain('ยังไม่มีลายเซ็น');

    // Step 3: Pressing Escape closes the modal
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('replaces an existing signature safely (deletes old Drive file only AFTER DB update succeeds)', async () => {
    const oldUrl = 'https://drive.google.com/file/d/oldSig111/view';
    const newUrl = 'https://drive.google.com/file/d/newSig222/view';
    const person = makeMockPerson({ signature_path: oldUrl });
    const onUpdated = vi.fn();

    mockReadFileAsDataUrl.mockResolvedValue('data:image/png;base64,ZmFrZQ==');
    mockUploadToGoogleDrive.mockResolvedValue({ url: newUrl, fileId: 'newSig222' });
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: person.id }, error: null });

    act(() => {
      root.render(
        <AdminSignatureModal
          open={true}
          person={person}
          onClose={vi.fn()}
          onUpdated={onUpdated}
        />
      );
    });

    expect(container.textContent).toContain('มีลายเซ็นแล้ว');

    const cameraInput = container.querySelector(
      'input[type="file"][capture="environment"]'
    ) as HTMLInputElement | null;
    expect(cameraInput).not.toBeNull();

    act(() => {
      triggerFileInput(cameraInput!, new File(['img'], 'new_sig.jpg', { type: 'image/jpeg' }));
    });

    const confirmCropBtn = container.querySelector(
      '[data-testid="mock-crop-confirm-btn"]'
    ) as HTMLButtonElement | null;
    await act(async () => {
      confirmCropBtn!.click();
    });

    // Must NOT pass destructive replaceFileUrl before DB persistence
    expect(mockUploadToGoogleDrive).toHaveBeenCalledWith(
      expect.not.objectContaining({ replaceFileUrl: oldUrl })
    );
    expect(mockUpdate).toHaveBeenCalledWith({ signature_path: newUrl });
    expect(onUpdated).toHaveBeenCalledWith(newUrl);
    // Old Drive file is deleted only after DB update succeeds
    expect(mockDeleteFromGoogleDrive).toHaveBeenCalledTimes(1);
    expect(mockDeleteFromGoogleDrive).toHaveBeenCalledWith(
      expect.objectContaining({
        fileUrlOrId: oldUrl,
        category: 'signature',
      })
    );
  });

  it('preserves old Drive file and rolls back orphaned upload when Scoped RLS rejects DB update', async () => {
    const oldUrl = 'https://drive.google.com/file/d/oldSig111/view';
    const orphanUrl = 'https://drive.google.com/file/d/orphanSig333/view';
    const person = makeMockPerson({ signature_path: oldUrl });
    const onUpdated = vi.fn();

    mockReadFileAsDataUrl.mockResolvedValue('data:image/png;base64,ZmFrZQ==');
    mockUploadToGoogleDrive.mockResolvedValue({ url: orphanUrl, fileId: 'orphanSig333' });
    // Simulate Scoped RLS returning 0 rows
    mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });

    act(() => {
      root.render(
        <AdminSignatureModal
          open={true}
          person={person}
          onClose={vi.fn()}
          onUpdated={onUpdated}
        />
      );
    });

    const fileInput = container.querySelector(
      'input[type="file"][accept="image/png,image/jpeg,image/webp"]'
    ) as HTMLInputElement | null;
    act(() => {
      triggerFileInput(fileInput!, new File(['png'], 'sig.png', { type: 'image/png' }));
    });

    const confirmCropBtn = container.querySelector(
      '[data-testid="mock-crop-confirm-btn"]'
    ) as HTMLButtonElement | null;
    await act(async () => {
      confirmCropBtn!.click();
    });

    // Orphaned new file is rolled back, old file is NOT deleted
    expect(mockDeleteFromGoogleDrive).toHaveBeenCalledTimes(1);
    expect(mockDeleteFromGoogleDrive).toHaveBeenCalledWith(
      expect.objectContaining({
        fileUrlOrId: orphanUrl,
        category: 'signature',
      })
    );
    expect(onUpdated).not.toHaveBeenCalled();
    expect(mockShowToast).toHaveBeenCalledWith(
      'ไม่มีสิทธิ์แก้ไขลายเซ็นของบุคลากรท่านนี้ หรือไม่พบข้อมูลบุคลากรในขอบเขตที่ดูแล',
      'error'
    );
    expect(container.textContent).toContain('มีลายเซ็นแล้ว');
  });

  it('does not delete Drive file when Scoped RLS rejects DB delete', async () => {
    const oldUrl = 'https://drive.google.com/file/d/oldSig111/view';
    const person = makeMockPerson({ signature_path: oldUrl });
    const onUpdated = vi.fn();

    mockConfirmDialog.mockResolvedValueOnce(true);
    mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });

    act(() => {
      root.render(
        <AdminSignatureModal
          open={true}
          person={person}
          onClose={vi.fn()}
          onUpdated={onUpdated}
        />
      );
    });

    const deleteBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('ลบลายเซ็น')
    );
    await act(async () => {
      deleteBtn!.click();
    });

    expect(mockDeleteFromGoogleDrive).not.toHaveBeenCalled();
    expect(onUpdated).not.toHaveBeenCalled();
    expect(mockShowToast).toHaveBeenCalledWith(
      'ไม่มีสิทธิ์แก้ไขลายเซ็นของบุคลากรท่านนี้ หรือไม่พบข้อมูลบุคลากรในขอบเขตที่ดูแล',
      'error'
    );
    expect(container.textContent).toContain('มีลายเซ็นแล้ว');
  });

  it('does not roll back persisted signature when onUpdated cache refresh throws', async () => {
    const newUrl = 'https://drive.google.com/file/d/persistedSig444/view';
    const person = makeMockPerson({ signature_path: null });
    const onUpdated = vi.fn().mockRejectedValueOnce(new Error('query refetch failed'));

    mockReadFileAsDataUrl.mockResolvedValue('data:image/png;base64,ZmFrZQ==');
    mockUploadToGoogleDrive.mockResolvedValue({ url: newUrl, fileId: 'persistedSig444' });
    mockMaybeSingle.mockResolvedValueOnce({ data: { id: person.id }, error: null });

    act(() => {
      root.render(
        <AdminSignatureModal
          open={true}
          person={person}
          onClose={vi.fn()}
          onUpdated={onUpdated}
        />
      );
    });

    const fileInput = container.querySelector(
      'input[type="file"][accept="image/png,image/jpeg,image/webp"]'
    ) as HTMLInputElement | null;
    act(() => {
      triggerFileInput(fileInput!, new File(['png'], 'sig.png', { type: 'image/png' }));
    });

    const confirmCropBtn = container.querySelector(
      '[data-testid="mock-crop-confirm-btn"]'
    ) as HTMLButtonElement | null;
    await act(async () => {
      confirmCropBtn!.click();
    });

    expect(mockUpdate).toHaveBeenCalledWith({ signature_path: newUrl });
    expect(mockDeleteFromGoogleDrive).not.toHaveBeenCalled();
    expect(container.textContent).toContain('มีลายเซ็นแล้ว');
  });
});
