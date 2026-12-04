#!/usr/bin/env bash
# 首次初始化数据目录时运行（以超级用户身份）：建应用角色和数据库，并装好需要超级用户权限的扩展。
# 按最小权限原则创建非超级用户应用角色（仅作为目标库所有者，无创建库/角色或越权权限）。
set -euo pipefail
: "${KIOKU_DB_USER:=kioku}"
: "${KIOKU_DB_PASSWORD:?需要 KIOKU_DB_PASSWORD}"
: "${KIOKU_DB_NAME:=kioku}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v user="$KIOKU_DB_USER" -v password="$KIOKU_DB_PASSWORD" -v db="$KIOKU_DB_NAME" <<'SQL'
CREATE ROLE :"user" LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'password';
CREATE DATABASE :"db" OWNER :"user";
SQL

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$KIOKU_DB_NAME" <<'SQL'
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS zhparser;
SQL
