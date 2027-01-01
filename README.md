# Mazo y Magia

Juego de cartas multijugador para navegador, con partidas de 2 a 50 personas. Supabase guarda el estado de cada sala en Postgres, valida las acciones con una función transaccional y distribuye cambios mediante canales privados de Realtime.

Versión actual: **1.0.0**. El historial de cambios está en la barra superior.

## Preparar Supabase

1. Crea un proyecto en Supabase.
2. En **Authentication → Sign In / Providers**, habilita **Allow new users to sign up**, **Email** y **Anonymous**.
3. En **Realtime → Settings**, desactiva el acceso público a los canales.
4. En un proyecto nuevo, ejecuta en orden las diez migraciones [`20261231000000_game_rooms.sql`](./supabase/migrations/20261231000000_game_rooms.sql), [`20261231010000_user_profiles.sql`](./supabase/migrations/20261231010000_user_profiles.sql), [`20261231020000_expansion_cards.sql`](./supabase/migrations/20261231020000_expansion_cards.sql), [`20261231030000_targeted_card_exchange.sql`](./supabase/migrations/20261231030000_targeted_card_exchange.sql), [`20261231040000_fix_hand_exchange_confirmation.sql`](./supabase/migrations/20261231040000_fix_hand_exchange_confirmation.sql), [`20261231050000_progression_quick_match.sql`](./supabase/migrations/20261231050000_progression_quick_match.sql), [`20261231060000_real_player_timer.sql`](./supabase/migrations/20261231060000_real_player_timer.sql), [`20270101000000_classic_elo.sql`](./supabase/migrations/20270101000000_classic_elo.sql), [`20270101010000_fix_progression_recording.sql`](./supabase/migrations/20270101010000_fix_progression_recording.sql) y [`20270101020000_play_shield_normally.sql`](./supabase/migrations/20270101020000_play_shield_normally.sql) en el SQL Editor del proyecto. En una base que ya tiene `public.game_rooms`, no vuelvas a ejecutar desde la primera migración: aplica únicamente las migraciones que todavía no se hayan ejecutado. GitHub Actions solo publica la web; no ejecuta SQL en Supabase.
5. Copia la URL del proyecto y su clave **Publishable** desde el panel **Connect**.

### Supabase Preview en GitHub

Si las migraciones anteriores se ejecutaron manualmente en el SQL Editor, Supabase puede tener el esquema pero no las versiones registradas en su historial. El check **Supabase Preview** puede entonces intentar recrear `game_rooms`. Enlaza el proyecto con Supabase CLI y consulta el historial con `pnpm exec supabase migration list --linked`. Para cada migración que ya esté aplicada en la base pero falte del historial remoto, registra la versión en la base enlazada con `pnpm exec supabase migration repair --status applied --remote <versión>`. `--remote` es necesario porque, sin esa opción, la CLI usa la base local. Para aplicar nuevas migraciones al proyecto enlazado, usa primero `pnpm exec supabase db push --remote --dry-run` para revisar qué se ejecutará y después `pnpm exec supabase db push --remote`. No registres como aplicada una migración que aún no se ejecutó. Después vuelve a ejecutar el check de Preview.

Las cuentas se registran con correo y contraseña; el nombre de usuario es el nombre público del perfil y debe ser único, sin distinguir mayúsculas de minúsculas. Supabase Auth gestiona las contraseñas: la aplicación no las guarda en la tabla de perfiles y no se almacenan en texto claro. Los nombres de usuario admiten de 3 a 18 letras, números o guiones bajos. El acceso anónimo sigue disponible sin cambios.

Las imágenes de perfil se guardan en el bucket público `avatars`, en PNG, JPEG o WebP de hasta 2 MB; otros jugadores pueden verlas. La clave Publishable está diseñada para estar en el navegador. No pongas una clave `Secret` ni `service_role` en el cliente.

## Ejecutar localmente

Necesitas Node.js 22 o superior y pnpm.

```sh
pnpm install
pnpm test
SUPABASE_URL=https://tu-proyecto.supabase.co \
SUPABASE_PUBLISHABLE_KEY=sb_publishable_tu_clave \
pnpm start
```

Abre [http://localhost:3000](http://localhost:3000). El usuario invitado y su sala se recuperan al recargar en el mismo navegador. Si se borra el almacenamiento del navegador, se pierde esa identidad anónima.

Las pruebas locales comprueban la compilación, la copia y el servicio de los sprites, el servidor web y la exposición de la configuración pública. Para probar partidas reales, configura un proyecto Supabase y aplica las siete migraciones en orden.

## Publicar en GitHub Pages

El workflow `.github/workflows/deploy-pages.yml` construye el sitio y lo publica en GitHub Pages al hacer push a `main` o al ejecutarlo manualmente.

1. Sube este proyecto a un repositorio de GitHub. Si la rama principal no se llama `main`, cambia el filtro de rama del workflow.
2. En **Settings → Secrets and variables → Actions → Variables**, crea `SUPABASE_URL` y `SUPABASE_PUBLISHABLE_KEY` con los valores del proyecto.
3. En **Settings → Pages**, selecciona **GitHub Actions** como fuente de publicación.
4. Haz push a `main` o ejecuta **Deploy to GitHub Pages** desde la pestaña **Actions**.

Cuando termine el workflow, la URL será `https://<usuario>.github.io/<repositorio>/`. El cliente usa rutas relativas para funcionar bajo esa subruta. La Publishable key se incluye en el JavaScript público del sitio por diseño; no uses una clave **Secret** ni `service_role`. La seguridad depende de RLS, la función `game_action` y los canales privados ya configurados en Supabase.

Cada sala admite hasta 50 personas. Las acciones se serializan por sala en Postgres y cada jugador recibe su mano mediante un canal privado propio; el canal de la sala solo distribuye el estado público. Las salas se eliminan cuando se va su último miembro; al pedir revancha, todos sus jugadores reciben la misma sala nueva y la sala anterior se elimina cuando empieza esa partida. En partidas con personas reales, el temporizador de un minuto se activa cuando vota la mitad o más de los jugadores y pasa automáticamente el turno vencido. Las salas que queden abandonadas se limpian al crear otra sala si llevan más de 24 horas inactivas. Comprueba los límites de conexiones y mensajes de Realtime del plan elegido antes de organizar una partida grande.

Supabase limita por defecto los nuevos inicios de sesión anónimos por dirección IP. Si muchas personas se conectan desde la misma red, revisa el límite de Auth y configura CAPTCHA o medidas antiabuso antes de aumentarlo.

## Progresión actual

Los jugadores con perfil reciben 40 XP al ganar y 18 al perder. Cada 100 XP se sube un nivel. Los rangos son Aprendiz (menos de 1100), Explorador (1100), Hechicero (1300) y Maestro (1600); los cosméticos se desbloquean al alcanzar su nivel indicado. Las misiones diarias cuentan partidas jugadas, victorias y Escudos, y se reinician según la fecha del servidor.

El ELO empieza en 1000 y usa la fórmula estándar con K=32: los puntos dependen del resultado y de la diferencia de rating; en partidas de más de dos personas, se compara con el rating medio de los rivales. Los invitados cuentan como rivales humanos con rating 1000; solo se guarda progreso para jugadores con perfil. Las partidas contra bots no modifican ELO.

## Cartas y turnos

- Cada persona empieza con cinco cartas; el mazo crece según el tamaño de la sala.
- Juega una carta del mismo color o del mismo número o símbolo que la carta de la mesa.
- Si no puedes (o no quieres) jugar, roba una carta. Después puedes jugarla si encaja o pasar.
- **Turbina** salta el turno siguiente; **Portal** cambia el sentido; **Lluvia** hace que la siguiente persona robe dos cartas y pierda el turno, salvo que responda con un **Escudo**.
- **Cometa** es comodín: elige Brasa, Marea, Chispa o Niebla.
- **Escudo** puede jugarse como una carta normal si coincide por color (o con otro Escudo); en ese caso pasa el turno. Si responde a Lluvia, cancela las dos cartas y conserva el turno.
- **Intercambio** permite elegir a otra persona y cambiar una carta de cada mano. Solo verás la mano del objetivo elegido y no podrás cambiarlo después; si es tu última carta, ganas directamente.

Las cartas usan ilustraciones SVG de `public/Sprites`, incluidas automáticamente en la compilación de GitHub Pages. La música ambiental y los efectos se sintetizan en el navegador; puedes activarlos por separado y ajustar el volumen desde **Sonido**. Por las restricciones de reproducción automática del navegador, el audio comienza después de la primera interacción.
