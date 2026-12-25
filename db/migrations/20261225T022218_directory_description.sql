-- New optional description. Existing listings stay unchanged and receive an empty value.
alter table directory_entries
  add column description text not null default '' check (char_length(description) <= 500);
