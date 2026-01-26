/**
 * VGGTSettings Component
 * Manages VGGT configuration settings form
 */

export interface VGGTSettingsData {
  confThreshold: number;
  predictionMode: 'pointmap' | 'depth';
  maskBlackBg: boolean;
  maskWhiteBg: boolean;
  maskSky: boolean;
  showCameras: boolean;
  alignY180: boolean;
  debugCameraAlignment: boolean;
}

export const defaultSettings: VGGTSettingsData = {
  confThreshold: 45,
  predictionMode: 'pointmap',
  maskBlackBg: false,
  maskWhiteBg: false,
  maskSky: false,
  showCameras: true,
  alignY180: true,
  debugCameraAlignment: false,
};

export class VGGTSettings {
  private form: HTMLElement;
  private confThresholdInput: HTMLInputElement;
  private confThresholdValue: HTMLElement;
  private predictionModeInputs: NodeListOf<HTMLInputElement>;
  private maskBlackBgInput: HTMLInputElement;
  private maskWhiteBgInput: HTMLInputElement;
  private maskSkyInput: HTMLInputElement;
  private showCamerasInput: HTMLInputElement;
  private alignY180Input: HTMLInputElement;
  private debugCameraAlignmentInput: HTMLInputElement;
  private submitBtn: HTMLButtonElement;
  private onSettingsChange?: (settings: VGGTSettingsData) => void;
  private onSubmit?: (settings: VGGTSettingsData) => void;

  constructor(formId: string, submitBtnId: string) {
    this.form = document.getElementById(formId)!;
    this.submitBtn = document.getElementById(submitBtnId) as HTMLButtonElement;

    // Get all form inputs
    this.confThresholdInput = document.getElementById('confThreshold') as HTMLInputElement;
    this.confThresholdValue = document.getElementById('confThresholdValue')!;
    this.predictionModeInputs = document.querySelectorAll('input[name="predictionMode"]');
    this.maskBlackBgInput = document.getElementById('maskBlackBg') as HTMLInputElement;
    this.maskWhiteBgInput = document.getElementById('maskWhiteBg') as HTMLInputElement;
    this.maskSkyInput = document.getElementById('maskSky') as HTMLInputElement;
    this.showCamerasInput = document.getElementById('showCameras') as HTMLInputElement;
    this.alignY180Input = document.getElementById('alignY180') as HTMLInputElement;
    this.debugCameraAlignmentInput = document.getElementById('debugCameraAlignment') as HTMLInputElement;

    this.initializeEventListeners();
    this.loadSettings();
  }

  private initializeEventListeners(): void {
    // Confidence threshold slider
    this.confThresholdInput.addEventListener('input', () => {
      const value = this.confThresholdInput.value;
      this.confThresholdValue.textContent = value;
      this.confThresholdInput.setAttribute('aria-valuenow', value);
      this.notifyChange();
    });

    // Prediction mode radio buttons
    this.predictionModeInputs.forEach(input => {
      input.addEventListener('change', () => {
        this.notifyChange();
      });
    });

    // Masking checkboxes
    [
      this.maskBlackBgInput,
      this.maskWhiteBgInput,
      this.maskSkyInput,
      this.showCamerasInput,
      this.alignY180Input,
      this.debugCameraAlignmentInput,
    ].forEach(input => {
      input.addEventListener('change', () => {
        this.notifyChange();
      });
    });

    // Submit button
    this.submitBtn.addEventListener('click', () => {
      this.handleSubmit();
    });
  }

  private loadSettings(): void {
    // Load from localStorage if available
    const saved = localStorage.getItem('vggtSettings');
    if (saved) {
      try {
        const settings = JSON.parse(saved) as VGGTSettingsData;
        this.setSettings(settings, { silent: true });
      } catch (e) {
        console.error('Failed to load saved settings:', e);
      }
    }
  }

  private saveSettings(): void {
    const settings = this.getSettings();
    localStorage.setItem('vggtSettings', JSON.stringify(settings));
  }

  private notifyChange(): void {
    const settings = this.getSettings();
    this.saveSettings();

    if (this.onSettingsChange) {
      this.onSettingsChange(settings);
    }
  }

  private handleSubmit(): void {
    if (this.submitBtn.disabled) {
      return;
    }

    const settings = this.getSettings();

    // Validate settings
    if (!this.validateSettings(settings)) {
      return;
    }

    if (this.onSubmit) {
      this.onSubmit(settings);
    }
  }

  private validateSettings(settings: VGGTSettingsData): boolean {
    // Basic validation
    if (settings.confThreshold < 0 || settings.confThreshold > 100) {
      this.showError('Confidence threshold must be between 0 and 100');
      return false;
    }

    if (!['pointmap', 'depth'].includes(settings.predictionMode)) {
      this.showError('Invalid prediction mode');
      return false;
    }

    return true;
  }

  private showError(message: string): void {
    console.error(message);
    this.showToast(message, 'error');
  }

  private showToast(message: string, type: 'error' | 'success' | 'info' = 'info'): void {
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.setAttribute('role', 'alert');
    toast.setAttribute('aria-live', 'assertive');
    toast.textContent = message;

    document.body.appendChild(toast);
    setTimeout(() => toast.classList.add('toast-visible'), 10);

    setTimeout(() => {
      toast.classList.remove('toast-visible');
      setTimeout(() => toast.remove(), 300);
    }, 4000);
  }

  // Public API
  public getSettings(): VGGTSettingsData {
    // Get selected prediction mode
    let predictionMode: 'pointmap' | 'depth' = 'pointmap';
    this.predictionModeInputs.forEach(input => {
      if (input.checked) {
        predictionMode = input.value as 'pointmap' | 'depth';
      }
    });

    return {
      confThreshold: parseInt(this.confThresholdInput.value, 10),
      predictionMode,
      maskBlackBg: this.maskBlackBgInput.checked,
      maskWhiteBg: this.maskWhiteBgInput.checked,
      maskSky: this.maskSkyInput.checked,
      showCameras: this.showCamerasInput.checked,
      alignY180: this.alignY180Input.checked,
      debugCameraAlignment: this.debugCameraAlignmentInput.checked,
    };
  }

  public setSettings(settings: Partial<VGGTSettingsData>, options: { silent?: boolean } = {}): void {
    if (settings.confThreshold !== undefined) {
      this.confThresholdInput.value = settings.confThreshold.toString();
      this.confThresholdValue.textContent = settings.confThreshold.toString();
    }

    if (settings.predictionMode !== undefined) {
      this.predictionModeInputs.forEach(input => {
        input.checked = input.value === settings.predictionMode;
      });
    }

    if (settings.maskBlackBg !== undefined) {
      this.maskBlackBgInput.checked = settings.maskBlackBg;
    }

    if (settings.maskWhiteBg !== undefined) {
      this.maskWhiteBgInput.checked = settings.maskWhiteBg;
    }

    if (settings.maskSky !== undefined) {
      this.maskSkyInput.checked = settings.maskSky;
    }

    if (settings.showCameras !== undefined) {
      this.showCamerasInput.checked = settings.showCameras;
    }

    if (settings.alignY180 !== undefined) {
      this.alignY180Input.checked = settings.alignY180;
    }

    if (settings.debugCameraAlignment !== undefined) {
      this.debugCameraAlignmentInput.checked = settings.debugCameraAlignment;
    }

    if (options.silent) {
      this.saveSettings();
    } else {
      this.notifyChange();
    }
  }

  public setSubmitEnabled(enabled: boolean): void {
    this.submitBtn.disabled = !enabled;
  }

  public setSubmitLoading(loading: boolean): void {
    if (loading) {
      this.submitBtn.disabled = true;
      this.submitBtn.classList.add('loading');
      this.submitBtn.innerHTML = '<span>Processing...</span>';
    } else {
      this.submitBtn.disabled = false;
      this.submitBtn.classList.remove('loading');
      this.submitBtn.innerHTML = '<span>Process Images</span>';
    }
  }

  public setOnSettingsChange(callback: (settings: VGGTSettingsData) => void): void {
    this.onSettingsChange = callback;
  }

  public setOnSubmit(callback: (settings: VGGTSettingsData) => void): void {
    this.onSubmit = callback;
  }

  public reset(): void {
    this.setSettings(defaultSettings);
    this.notifyChange();
  }

  public getFormData(): Record<string, string | boolean | number> {
    const settings = this.getSettings();
    return {
      confThreshold: settings.confThreshold,
      predictionMode: settings.predictionMode,
      maskBlackBg: settings.maskBlackBg,
      maskWhiteBg: settings.maskWhiteBg,
      maskSky: settings.maskSky,
      showCameras: settings.showCameras,
      alignY180: settings.alignY180,
      debugCameraAlignment: settings.debugCameraAlignment,
    };
  }
}
