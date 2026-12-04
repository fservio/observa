import type {Event} from "./engine";
// These queries enforce sequence CAS only, NOT authorization.
// Do not wire the append query directly to a public endpoint. The final adapter MUST
// combine authoritative session/ACL/member/evidence predicates with this INSERT atomically.
export const HISTORY = `SELECT tenant_id,room_id,seq,actor_id,occurred_at,payload_json FROM response_events
 WHERE tenant_id=? AND room_id=? ORDER BY seq LIMIT 2001`;
export const ROOM_BY_INCIDENT = `SELECT room_id FROM response_events WHERE tenant_id=? AND incident_id=? AND seq=1`;
export const APPEND_VALUES = (e:Event):unknown[]=>[e.tenantId,e.roomId,e.seq,e.actorId,e.at,e.command.kind,e.command.kind==="create"?e.command.incidentId:null,JSON.stringify(e.command)];
export const INSERT_COLUMNS = `INSERT INTO response_events(tenant_id,room_id,seq,actor_id,occurred_at,kind,incident_id,payload_json)`;
