declare module 'ali-oss' {
  export interface OSSOptions {
    region: string;
    bucket: string;
    accessKeyId: string;
    accessKeySecret: string;
    secure?: boolean;
  }

  export interface SignatureUrlOptions {
    method?: string;
    expires?: number;
    headers?: Record<string, string>;
  }

  export interface PutOptions {
    headers?: Record<string, string>;
  }

  export default class OSS {
    constructor(options: OSSOptions);
    signatureUrl(name: string, options?: SignatureUrlOptions): string;
    put(name: string, data: Buffer | string | Uint8Array, options?: PutOptions): Promise<unknown>;
    delete(name: string): Promise<unknown>;
  }
}
