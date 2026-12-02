import { uiBridge, UiBridgeApi } from '../bridges';

export const showToast = (text: string, optionsOrType?: Parameters<UiBridgeApi['showToast']>[1]): void => {
  uiBridge.current?.showToast(text, optionsOrType);
};

export const languageForToast = (): string => uiBridge.current?.languageRef.current ?? 'en';
