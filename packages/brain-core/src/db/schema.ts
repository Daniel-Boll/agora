import { DatabaseSync } from 'node:sqlite'

export const SCHEMA_VERSION = 1

const DDL = `
CREATE TABLE graph_change(
  rev INTEGER PRIMARY KEY, at_ms INTEGER NOT NULL, actor TEXT NOT NULL,
  operation TEXT NOT NULL, delta_json TEXT NOT NULL CHECK(json_valid(delta_json))
) STRICT;
CREATE TABLE topic(
  id TEXT PRIMARY KEY, parent TEXT REFERENCES topic(id),
  title TEXT NOT NULL, CHECK(parent IS NULL OR parent<>id)
) STRICT;
CREATE INDEX topic_tree ON topic(parent);
CREATE TABLE concept(
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, slug TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('active','merged','split','retired')),
  redirect TEXT REFERENCES concept(id), UNIQUE(scope,slug),
  CHECK((status='merged')=(redirect IS NOT NULL)), CHECK(redirect<>id)
) STRICT;
CREATE TABLE assessment(
  concept_id TEXT NOT NULL REFERENCES concept(id), ver INTEGER NOT NULL,
  since_rev INTEGER NOT NULL REFERENCES graph_change(rev),
  contract_json TEXT NOT NULL CHECK(json_valid(contract_json)),
  PRIMARY KEY(concept_id,ver)
) STRICT;
CREATE TABLE membership(
  topic_id TEXT NOT NULL REFERENCES topic(id), concept_id TEXT NOT NULL REFERENCES concept(id),
  PRIMARY KEY(topic_id,concept_id)
) STRICT;
CREATE INDEX membership_concept ON membership(concept_id);
CREATE TABLE term(
  scope TEXT NOT NULL, norm TEXT NOT NULL, concept_id TEXT NOT NULL REFERENCES concept(id),
  label TEXT NOT NULL, PRIMARY KEY(scope,norm,concept_id)
) STRICT;
CREATE INDEX term_owner ON term(concept_id);
CREATE VIRTUAL TABLE concept_search USING fts5(concept_id UNINDEXED, title, aliases, definition);
CREATE TABLE edge(
  src TEXT NOT NULL REFERENCES concept(id), dst TEXT NOT NULL REFERENCES concept(id),
  kind TEXT NOT NULL CHECK(kind IN ('hard','soft','refines','analogy','contrast')),
  rationale TEXT NOT NULL, PRIMARY KEY(src,dst,kind), CHECK(src<>dst),
  CHECK(kind NOT IN ('analogy','contrast') OR src<dst)
) STRICT;
CREATE INDEX edge_out ON edge(src,kind,dst);
CREATE INDEX edge_in ON edge(dst,kind,src);
CREATE TABLE proposal(
  id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, base_rev INTEGER NOT NULL REFERENCES graph_change(rev),
  body_json TEXT NOT NULL CHECK(json_valid(body_json)), state TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX pending_proposal ON proposal(fingerprint) WHERE state='pending';

CREATE TABLE goal(id TEXT PRIMARY KEY, title TEXT NOT NULL) STRICT;
CREATE TABLE target(
  goal_id TEXT NOT NULL REFERENCES goal(id), concept_id TEXT NOT NULL, ver INTEGER NOT NULL,
  level INTEGER NOT NULL CHECK(level BETWEEN 1 AND 5),
  PRIMARY KEY(goal_id,concept_id), FOREIGN KEY(concept_id,ver) REFERENCES assessment
) STRICT;
CREATE TABLE session(
  id TEXT PRIMARY KEY, goal_id TEXT NOT NULL REFERENCES goal(id), rev INTEGER NOT NULL,
  state_json TEXT NOT NULL CHECK(json_valid(state_json))
) STRICT;
CREATE TABLE probe(
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES session(id),
  concept_id TEXT NOT NULL, ver INTEGER NOT NULL, graph_rev INTEGER NOT NULL REFERENCES graph_change(rev),
  family TEXT NOT NULL, episode TEXT NOT NULL, issued_ms INTEGER NOT NULL,
  spec_json TEXT NOT NULL CHECK(json_valid(spec_json)),
  closed_ms INTEGER, UNIQUE(id,concept_id,ver),
  FOREIGN KEY(concept_id,ver) REFERENCES assessment
) STRICT;
CREATE UNIQUE INDEX one_open_probe ON probe(session_id) WHERE closed_ms IS NULL;
CREATE INDEX episode_history ON probe(concept_id,ver,episode,issued_ms);
CREATE TABLE submission(
  id TEXT PRIMARY KEY, probe_id TEXT NOT NULL UNIQUE REFERENCES probe(id),
  received_ms INTEGER NOT NULL, input_hash TEXT NOT NULL, private_ref TEXT,
  base_json TEXT NOT NULL CHECK(json_valid(base_json)),
  status TEXT NOT NULL CHECK(status IN ('pending','done','cancelled')),
  UNIQUE(id,probe_id)
) STRICT;
CREATE TABLE evidence_event(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
  concept_id TEXT NOT NULL, ver INTEGER NOT NULL, at_ms INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('check','cue','claim','void')),
  submission_id TEXT UNIQUE, probe_id TEXT, voids INTEGER UNIQUE REFERENCES evidence_event(seq),
  policy TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)),
  CHECK((kind='check')=(submission_id IS NOT NULL)),
  CHECK((submission_id IS NULL)=(probe_id IS NULL)),
  CHECK((kind='void')=(voids IS NOT NULL)),
  FOREIGN KEY(concept_id,ver) REFERENCES assessment,
  FOREIGN KEY(submission_id,probe_id) REFERENCES submission(id,probe_id),
  FOREIGN KEY(probe_id,concept_id,ver) REFERENCES probe(id,concept_id,ver)
) STRICT;
CREATE INDEX replay_skill ON evidence_event(concept_id,ver,seq);
CREATE TRIGGER evidence_no_update BEFORE UPDATE ON evidence_event
BEGIN SELECT RAISE(ABORT,'append only'); END;
CREATE TRIGGER evidence_no_delete BEFORE DELETE ON evidence_event
BEGIN SELECT RAISE(ABORT,'append only'); END;
CREATE TRIGGER valid_void BEFORE INSERT ON evidence_event WHEN NEW.kind='void'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM evidence_event e WHERE e.seq=NEW.voids AND e.kind<>'void'
      AND e.concept_id=NEW.concept_id AND e.ver=NEW.ver
  ) THEN RAISE(ABORT,'invalid correction') END;
END;
CREATE TABLE skill_state(
  concept_id TEXT NOT NULL, ver INTEGER NOT NULL, through_seq INTEGER NOT NULL,
  level INTEGER NOT NULL CHECK(level BETWEEN 0 AND 5),
  peak INTEGER NOT NULL CHECK(peak BETWEEN level AND 5),
  detail_json TEXT NOT NULL CHECK(json_valid(detail_json)),
  PRIMARY KEY(concept_id,ver), FOREIGN KEY(concept_id,ver) REFERENCES assessment
) STRICT;
CREATE TABLE recall_state(
  concept_id TEXT NOT NULL, ver INTEGER NOT NULL, profile TEXT NOT NULL,
  s REAL NOT NULL CHECK(s>0), d REAL NOT NULL CHECK(d BETWEEN 1 AND 10),
  last_ms INTEGER NOT NULL, due_ms INTEGER NOT NULL CHECK(due_ms>last_ms),
  lapses INTEGER NOT NULL CHECK(lapses>=0), last_seq INTEGER NOT NULL REFERENCES evidence_event(seq),
  PRIMARY KEY(concept_id,ver), FOREIGN KEY(concept_id,ver) REFERENCES assessment
) STRICT;
CREATE INDEX due_queue ON recall_state(due_ms,concept_id,ver);
CREATE TABLE claim_state(
  concept_id TEXT NOT NULL, ver INTEGER NOT NULL, code TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('suspected','active','challenged','resolved')),
  critical INTEGER NOT NULL CHECK(critical IN (0,1)), last_seq INTEGER NOT NULL REFERENCES evidence_event(seq),
  detail_json TEXT NOT NULL CHECK(json_valid(detail_json)),
  PRIMARY KEY(concept_id,ver,code), FOREIGN KEY(concept_id,ver) REFERENCES assessment
) STRICT;
CREATE INDEX open_claims ON claim_state(concept_id,ver,critical) WHERE status<>'resolved';
CREATE TABLE outbox(
  cursor INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES session(id),
  session_rev INTEGER NOT NULL, request_id TEXT NOT NULL UNIQUE,
  response_json TEXT NOT NULL CHECK(json_valid(response_json)),
  UNIQUE(session_id,session_rev)
) STRICT;
CREATE TABLE artifact(
  hash TEXT PRIMARY KEY, kind TEXT NOT NULL, manifest TEXT NOT NULL CHECK(json_valid(manifest)),
  status TEXT NOT NULL, blob_ref TEXT
) STRICT;
CREATE TABLE stage_action(
  probe_id TEXT NOT NULL REFERENCES probe(id), artifact_hash TEXT NOT NULL REFERENCES artifact(hash),
  mount TEXT NOT NULL, n INTEGER NOT NULL CHECK(n>0), at_ms INTEGER NOT NULL,
  action_json TEXT NOT NULL CHECK(json_valid(action_json)),
  PRIMARY KEY(probe_id,mount,n)
) STRICT;
CREATE TABLE signal(
  principal TEXT NOT NULL, request_id TEXT NOT NULL, received_ms INTEGER NOT NULL,
  concept_id TEXT REFERENCES concept(id), topic_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('exposure','struggle')), day_utc INTEGER NOT NULL,
  digest TEXT NOT NULL, expires_ms INTEGER NOT NULL, PRIMARY KEY(principal,request_id),
  UNIQUE(principal,topic_key,kind,day_utc)
) STRICT;
CREATE INDEX recent_signal ON signal(topic_key,kind,received_ms);
CREATE INDEX signal_expiry ON signal(expires_ms);
`

/**
 * Opens a Brain database and creates the schema on first use. Every connection needs these pragmas:
 * `recursive_triggers` is what makes the append-only triggers also stop `INSERT OR REPLACE`.
 */
export function openBrain(path: string): DatabaseSync {
  const db = new DatabaseSync(path)
  try {
    db.exec(`
      PRAGMA busy_timeout = 2500;
      PRAGMA foreign_keys = ON;
      PRAGMA recursive_triggers = ON;
      PRAGMA journal_mode = WAL;
    `)
    migrate(db)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function migrate(db: DatabaseSync): void {
  const version = () => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
  if (version() === SCHEMA_VERSION) return
  db.exec('BEGIN IMMEDIATE')
  try {
    // Read again under the write lock: another process may have just created the schema.
    const current = version()
    if (current > SCHEMA_VERSION)
      throw new Error(`database schema ${current} is newer than this build (${SCHEMA_VERSION})`)
    if (current === 0) {
      db.exec(DDL)
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
