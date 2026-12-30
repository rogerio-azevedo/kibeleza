-- Rollback revisado da migration 0008_encaixe_agendamento
ALTER TABLE "appointments" DROP COLUMN IF EXISTS "is_squeeze_in";
