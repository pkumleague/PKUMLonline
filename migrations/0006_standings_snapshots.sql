create table standings_source (
  id integer primary key check (id = 1),
  version integer not null
);
insert into standings_source values (1, 0);

create table standings_snapshots (
  season text primary key,
  source_version integer not null,
  rules_key text not null,
  payload text not null,
  updated_at text not null default (datetime('now'))
);

create trigger standings_game_insert after insert on games when new.status = 'finished'
begin update standings_source set version = version + 1 where id = 1; end;
create trigger standings_game_update after update on games when old.status = 'finished' or new.status = 'finished'
begin update standings_source set version = version + 1 where id = 1; end;
create trigger standings_game_delete after delete on games when old.status = 'finished'
begin update standings_source set version = version + 1 where id = 1; end;
create trigger standings_penalty_insert after insert on penalties
begin update standings_source set version = version + 1 where id = 1; end;
create trigger standings_penalty_update after update on penalties
begin update standings_source set version = version + 1 where id = 1; end;
create trigger standings_penalty_delete after delete on penalties
begin update standings_source set version = version + 1 where id = 1; end;
