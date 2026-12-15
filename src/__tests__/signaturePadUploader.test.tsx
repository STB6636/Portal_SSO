// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignaturePadUploader } from '@/components/common/SignaturePadUploader';

const mockFetchDriveImageAsDataUrl = vi.fn();
const mockShowToast = vi.fn();

vi.mock('@/services/driveStorageService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/driveStorageService')>();
  return {
    ...actual,
    fetchDriveImageAsDataUrl: (...args: unknown[]) => mockFetchDriveImageAsDataUrl(...args),
    uploadImageViaGas: vi.fn(),
    deleteDriveFileViaGas: vi.fn(),
  };
});

vi.mock('@/contexts/SettingsContext', () => ({
  useSettings: () => ({ settings: { gas_drive_url: 'https://script.google.com/macros/s/test/exec' } }),
}));

vi.mock('@/hooks/useScopedPermissions', () => ({
  useScopedPermissions: () => ({ isSuperAdmin: false }),
}));

vi.mock('@/stores/useUiStore', () => ({
  useUiStore: (selector: (s: { showToast: typeof mockShowToast }) => unknown) =>
    selector({ showToast: mockShowToast }),
}));

vi.mock('@/components/common/SignatureCropModal', () => ({
  SignatureCropModal: (props: {
    open: boolean;
    file: File | null;
    initialRemoveWhiteBg?: boolean;
  }) =>
    props.open ? (
      <div data-testid="mock-signature-crop-modal">
        <span data-testid="mock-crop-file-name">{props.file?.name ?? ''}</span>
        <span data-testid="mock-crop-remove-bg">{String(props.initialRemoveWhiteBg)}</span>
      </div>
    ) : null,
}));

describe('SignaturePadUploader (แก้ไขลายเซ็น flow)', () => {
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

  const findEditButton = () =>
    Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('แก้ไขลายเซ็น')
    ) ?? null;

  it('hides แก้ไขลายเซ็น button when no current signature exists', () => {
    act(() => {
      root.render(<SignaturePadUploader value="" onUploaded={vi.fn()} />);
    });
    expect(findEditButton()).toBeNull();
  });

  it('fetches Drive signature and opens SignatureCropModal with initialRemoveWhiteBg=false', async () => {
    const validPngDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    mockFetchDriveImageAsDataUrl.mockResolvedValueOnce(validPngDataUrl);

    act(() => {
      root.render(
        <SignaturePadUploader
          value="https://drive.google.com/file/d/abc123/view"
          onUploaded={vi.fn()}
        />
      );
    });

    const editBtn = findEditButton();
    expect(editBtn).not.toBeNull();

    await act(async () => {
      editBtn!.click();
    });

    expect(mockFetchDriveImageAsDataUrl).toHaveBeenCalledWith({
      fileUrlOrId: 'https://drive.google.com/file/d/abc123/view',
      category: 'signature',
      settings: { gas_drive_url: 'https://script.google.com/macros/s/test/exec' },
    });
    expect(container.querySelector('[data-testid="mock-signature-crop-modal"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="mock-crop-file-name"]')?.textContent).toBe(
      'signature-edit.png'
    );
    expect(container.querySelector('[data-testid="mock-crop-remove-bg"]')?.textContent).toBe(
      'false'
    );
  });

  it('shows error toast and does not open modal when fetchDriveImageAsDataUrl returns null or empty payload', async () => {
    mockFetchDriveImageAsDataUrl
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('data:image/png;base64,');

    act(() => {
      root.render(
        <SignaturePadUploader
          value="https://drive.google.com/file/d/abc123/view"
          onUploaded={vi.fn()}
        />
      );
    });

    const editBtn = findEditButton();
    expect(editBtn).not.toBeNull();

    // Case 1: null response
    await act(async () => {
      editBtn!.click();
    });
    expect(mockShowToast).toHaveBeenCalledWith(
      'ไม่สามารถโหลดรูปลายเซ็นเดิมเพื่อแก้ไขได้ กรุณาลองใหม่หรือเลือกไฟล์ใหม่',
      'error'
    );
    expect(container.querySelector('[data-testid="mock-signature-crop-modal"]')).toBeNull();

    // Case 2: empty base64 payload
    await act(async () => {
      editBtn!.click();
    });
    expect(mockShowToast).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[data-testid="mock-signature-crop-modal"]')).toBeNull();
  });
});
