import { contextBridge, ipcRenderer } from 'electron';
import { createClient } from './bridge';

contextBridge.exposeInMainWorld('vpn', createClient(ipcRenderer));
