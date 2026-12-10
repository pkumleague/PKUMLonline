-- Monotonic edit versions, retained after deletion to prevent stale/ABA writes.
create table edit_versions (
  resource text not null,
  record_id text not null,
  version integer not null,
  primary key (resource, record_id)
);
insert into edit_versions select 'games', id, 0 from games;
insert into edit_versions select 'penalties', id, 0 from penalties;
insert into edit_versions select 'unarranged', id, 0 from unarranged_games;
insert into edit_versions values ('schedule', 'main', 0);
create table edit_conflict_guard (id integer primary key check (id = 1));
insert into edit_conflict_guard values (1);

create trigger edit_game_insert after insert on games begin
  insert into edit_versions values ('games', new.id, 1)
  on conflict(resource, record_id) do update set version = version + 1;
end;
create trigger edit_game_update after update on games begin
  update edit_versions set version = version + 1 where resource = 'games' and record_id = new.id;
end;
create trigger edit_game_delete after delete on games begin
  update edit_versions set version = version + 1 where resource = 'games' and record_id = old.id;
end;
create trigger edit_penalty_insert after insert on penalties begin
  insert into edit_versions values ('penalties', new.id, 1)
  on conflict(resource, record_id) do update set version = version + 1;
end;
create trigger edit_penalty_update after update on penalties begin
  update edit_versions set version = version + 1 where resource = 'penalties' and record_id = new.id;
end;
create trigger edit_penalty_delete after delete on penalties begin
  update edit_versions set version = version + 1 where resource = 'penalties' and record_id = old.id;
end;
create trigger edit_unarranged_insert after insert on unarranged_games begin
  insert into edit_versions values ('unarranged', new.id, 1)
  on conflict(resource, record_id) do update set version = version + 1;
end;
create trigger edit_unarranged_update after update on unarranged_games begin
  update edit_versions set version = version + 1 where resource = 'unarranged' and record_id = new.id;
end;
create trigger edit_unarranged_delete after delete on unarranged_games begin
  update edit_versions set version = version + 1 where resource = 'unarranged' and record_id = old.id;
end;
create trigger edit_round_insert after insert on rounds begin
  update edit_versions set version = version + 1 where resource = 'games' and record_id = new.game_id;
end;
create trigger edit_round_update after update on rounds begin
  update edit_versions set version = version + 1 where resource = 'games' and record_id = new.game_id;
end;
create trigger edit_round_delete after delete on rounds begin
  update edit_versions set version = version + 1 where resource = 'games' and record_id = old.game_id;
end;
create trigger edit_schedule_insert after insert on edit_versions when new.resource in ('games', 'unarranged') begin
  update edit_versions set version = version + 1 where resource = 'schedule' and record_id = 'main';
end;
create trigger edit_schedule_update after update on edit_versions when new.resource in ('games', 'unarranged') begin
  update edit_versions set version = version + 1 where resource = 'schedule' and record_id = 'main';
end;
create trigger edit_draft_insert after insert on schedule_draft_state begin
  update edit_versions set version = version + 1 where resource = 'schedule' and record_id = 'main';
end;
create trigger edit_draft_update after update on schedule_draft_state begin
  update edit_versions set version = version + 1 where resource = 'schedule' and record_id = 'main';
end;
create trigger edit_draft_delete after delete on schedule_draft_state begin
  update edit_versions set version = version + 1 where resource = 'schedule' and record_id = 'main';
end;
