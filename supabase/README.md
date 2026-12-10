# Base Supabase du calendrier (Team Calendar)

Scripts à coller dans **Supabase → SQL Editor**, dans cet ordre. Toujours sur **smal-dev d'abord**, puis sur **smal-prod** une fois les tests validés.

| Ordre | Fichier | smal-dev | smal-prod |
|---|---|---|---|
| 1 | `migrations/001_schema.sql` : tables, règles de sécurité (RLS), temps réel | oui | oui |
| 2 | `tests/001_rls_tests.sql` : 30 tests de sécurité, chaque ligne doit afficher `ok = true` | oui (autant de fois que voulu) | **non** |
| 3 | `migrations/002_premier_admin.sql` : te nomme administrateur (remplace l'adresse dans l'éditeur) | oui | oui |
| 4 | `migrations/003_photos_profils.sql` : espace privé des photos de profil | oui | oui |
| 5 | `tests/003_photos_tests.sql` : 7 tests de sécurité des photos (`ok = true` partout) | oui | **non** |
| 6 | `migrations/004_purge_corbeille.sql` : vide chaque nuit la corbeille de plus de 30 jours | oui | oui |
| 7 | `migrations/005_notifications.sql` : notifications, rappels, envoi push (puis la ligne `private.push_config`, hors dépôt) | oui | oui |
| 8 | `tests/005_notifications_tests.sql` : 15 tests des notifications (`ok = true` partout) | oui | **non** |
| 9 | `migrations/006_poles.sql` : cloison stricte Vélo / Trail (courses, membres, photos, notifications) | oui | oui |
| 10 | `tests/006_poles_tests.sql` : 15 tests de la cloison (`ok = true` partout) | oui | **non** |
| 11 | `migrations/007_acte2.sql` : photos des courses, discussion par course, notifications commentaires / covoiturage | oui | oui |
| 12 | `tests/007_acte2_tests.sql` : 11 tests (`ok = true` partout) | oui | **non** |
| 13 | `migrations/008_profils_sport.sql` : disciplines et spécialités par sport (Vélo / Trail) | oui | oui |
| 14 | `migrations/009_sorties_express.sql` : sorties express (entraînements), mêmes règles que les courses | oui | oui |

Règles :
- Une migration ne se lance qu'**une fois** par projet. Une nouvelle évolution = un nouveau fichier `003_…`.
- Jamais de clé secrète, de mot de passe ni d'adresse e-mail dans ces fichiers : le dépôt est public.
- La clé publique (`anon`) peut être dans le site : ce sont les règles RLS qui protègent les données.
