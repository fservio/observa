export type LibraryDocument = { id:string; title:string; revision:number; liveVersion:number|null; validUntil:number|null };
export type Library = { documents:LibraryDocument[]; truncated:boolean; canManage:boolean; canApprove:boolean; canRequestEgress:boolean; egressEnabled:boolean };
export type Version = { id:string; number:number; state:"draft"|"approved"|"superseded"|"revoked"; validUntil:number;
  hash:string; manifest:string; source:string; author:string; reviewer:string|null; approvedAt:number|null; egress:0|1 };
export type DocumentDetail = { id:string; title:string; revision:number; versions:Version[]; grants:{actorId:string;expiresAt:number|null}[]; truncated:boolean };
export type Excerpt = { ordinal:number; locator:string; text:string };
export type SearchHit = { documentId:string; versionId:string; chunkId:string; title:string; locator:string; text:string; validUntil:number|null };
