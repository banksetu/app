import {showMessage} from '../../uiDialogs';
import { requireLicensedWrite } from "../../core/licenseAccess";
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

export const isAndroid = () => Capacitor.getPlatform() === 'android';
const NativePrint = registerPlugin<{ print(options?: {duplex?: boolean}): Promise<void>;printPdf(options:{base64:string}):Promise<void> }>('BankSetuPrint');
const NativeShare = registerPlugin<{ openExternalUrl(options: { url: string }): Promise<void> }>('BankSetuShare');
const NativeStorage = registerPlugin<{info():Promise<{totalBytes:number;availableBytes:number;appDataBytes:number;appDataComplete:boolean}>}>('BankSetuStorage');
export const androidStorageInfo = () => NativeStorage.info();
const NativeUpdate = registerPlugin<{
  downloadAndInstall(options: { url: string }): Promise<void>;
  addListener(eventName: 'downloadProgress', listenerFunc: (event: { downloaded: number; total: number; percent: number }) => void): Promise<{ remove: () => Promise<void> }>;
}>('BankSetuUpdate');
export function startAndroidRuntime() {
  if (!isAndroid()) return;
  window.print = () => { void printAndroidDocument(false).catch(error => showMessage(error instanceof Error?error.message:'Printing could not be started. Please retry.')); };
}
export async function printAndroidDocument(duplex: boolean) {
  await requireLicensedWrite();
  await NativePrint.print({duplex});
}
export async function printAndroidPdf(base64:string){await requireLicensedWrite();await NativePrint.printPdf({base64});}
export async function shareAndroidBackup(text: string) {
  const path = `BankSetu-backup-${Date.now()}.json`;
  const result = await Filesystem.writeFile({path, data: text, directory: Directory.Cache, encoding: Encoding.UTF8});
  try {
    await Share.share({title: 'Bank Setu backup', files: [result.uri], dialogTitle: 'Save your workspace backup'});
  } finally {
    // Keep the temporary file long enough for the chosen app to read it.
    setTimeout(() => { void Filesystem.deleteFile({path, directory: Directory.Cache}).catch(() => undefined); }, 300000);
  }
}

export async function openAndroidExternalUrl(url: string) {
  await NativeShare.openExternalUrl({ url });
}

export async function downloadAndroidUpdate(url: string, onProgress: (percent: number, bytes?: {downloaded:number;total:number}) => void) {
  const listener = await NativeUpdate.addListener('downloadProgress', (event) => {
    onProgress(event.percent >= 0 ? Math.min(100, Math.max(0, event.percent)) : -1,{downloaded:event.downloaded,total:event.total});
  });
  try {
    await NativeUpdate.downloadAndInstall({ url });
  } finally {
    await listener.remove().catch(() => undefined);
  }
}
