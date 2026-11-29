-- =====================================================================
-- Rótulos da VLM (vlm/moondream_vlm.py) → tipos de ocorrência.
-- Rodar UMA vez, depois de db/002:
--   mysql -u root -p hackathon_fatec < db/004_rotulos_vlm.sql
-- O backend manda à VLM só os rótulos desta tabela; a VLM sempre acrescenta
-- `not_a_problem`. Rótulos da VLM sem tipo no banco (flooding,
-- exposed_wiring, abandoned_vehicle) ficam de fora até a equipe criar o tipo.
-- =====================================================================

SET NAMES utf8mb4;

USE `hackathon_fatec`;

CREATE TABLE `rotulos_vlm` (
  `rotulo`        VARCHAR(40) NOT NULL,
  `id_tipo_ocorr` INT NOT NULL,
  PRIMARY KEY (`rotulo`),
  KEY `fk_rotulo_tipo` (`id_tipo_ocorr`),
  CONSTRAINT `fk_rotulo_tipo` FOREIGN KEY (`id_tipo_ocorr`) REFERENCES `tipos_ocorrencias` (`id_tipo_ocorr`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT INTO `rotulos_vlm` (`rotulo`, `id_tipo_ocorr`)
SELECT r.rotulo, t.id_tipo_ocorr
  FROM (
    SELECT 'broken_streetlight' AS rotulo, 'Poste apagado' AS tipo UNION ALL
    SELECT 'pothole',              'Buraco na via' UNION ALL
    SELECT 'garbage_accumulation', 'Lixo acumulado' UNION ALL
    SELECT 'water_leak',           'Vazamento de água' UNION ALL
    SELECT 'broken_traffic_light', 'Semáforo com defeito' UNION ALL
    SELECT 'fallen_branch',        'Galho caído' UNION ALL
    SELECT 'clogged_drain',        'Bueiro entupido' UNION ALL
    SELECT 'dangerous_tree',       'Árvore em risco' UNION ALL
    SELECT 'dangerous_branch',     'Árvore em risco' UNION ALL
    SELECT 'damaged_sidewalk',     'Calçada danificada' UNION ALL
    SELECT 'construction_debris',  'Entulho em via pública' UNION ALL
    SELECT 'open_sewage',          'Esgoto a céu aberto'
  ) r
  JOIN `tipos_ocorrencias` t ON t.descricao_tipo = r.tipo;
