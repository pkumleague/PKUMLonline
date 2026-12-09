create table penalties (
  id text primary key,
  season text not null,
  stage text not null check (stage in ('常规赛', '半决赛', '决赛')),
  date text not null,
  target_type text not null check (target_type in ('team', 'player')),
  team text not null,
  player text,
  amount integer not null check (typeof(amount) = 'integer' and amount < 0),
  reason text not null check (length(trim(reason)) > 0),
  created_by text not null,
  updated_by text not null,
  created_at text not null default (datetime('now')),
  updated_at text not null default (datetime('now')),
  check ((target_type = 'team' and player is null) or (target_type = 'player' and length(trim(player)) > 0))
);
create index penalties_season_stage on penalties(season, stage);
