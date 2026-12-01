# Production Deployment Steps

Current production deployment is manual.

Build, download, and transfer the docker image to the server.

```sh
docker build -t tamufindr:prod .
docker save tamufindr:prod | gzip > tamufindr-prod.tar.gz

scp -i ~/.ssh/LightsailDefaultKey-us-east-2.pem \
  tamufindr-prod.tar.gz Caddyfile .env.production \
  ubuntu@77.113.130.242:~/tamufindr/

scp -i ~/.ssh/LightsailDefaultKey-us-east-2.pem \
  compose.prod.yaml \
  ubuntu@77.113.130.242:~/tamufindr/compose.yaml
```

On the server, load the image.

```sh
cd ~/tamufindr
sudo docker load -i tamufindr-prod.tar.gz
```

### Set up photo storage

From `~/tamufindr` on the server, create the photo directory once before running Compose:

```sh
sudo install -d -m 2770 -o 1000 -g 1000 .local/item-images
```

This creates a folder on the server's existing disk and sets permissions so the app can save
photos and the matching job can remove expired files. Both containers mount the folder at
`/data/item-images`. Photos survive container replacement as long as you keep
`~/tamufindr/.local/item-images`.

### Start the application

Start the db, apply the migrations, and start the application. Run the seed command only when
setting up a new database.

```sh
sudo docker compose --env-file .env.production up -d db
sudo docker compose --env-file .env.production run --rm app ./node_modules/.bin/prisma migrate deploy
sudo docker compose --env-file .env.production run --rm app ./node_modules/.bin/prisma db seed
sudo docker compose --env-file .env.production up -d
```

Set user as Admin.

```sh
sudo docker compose --env-file .env.production exec db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

```sql
UPDATE "user"
SET role = 'ADMIN'
WHERE email = 'your-netid@tamu.edu'
RETURNING id, email, role;
\q
```

## Periodic Matching

The matching job runs in a separate Python container on this instance.
A systemd timer runs it every five minutes and catches up once after downtime. It connects
to the existing production database over the private Compose network. It also permanently
deletes resolved tickets after their 30-day retention period. After the database transaction
commits, it removes app-generated photo files more than one hour old that no longer have a
database record. Check the job log for `images_removed` and any cleanup errors.

Build and transfer the matching image and timer files from your local machine

```sh
docker build -t tamufindr-matching:prod matching-job
docker save tamufindr-matching:prod | gzip > tamufindr-matching-prod.tar.gz

scp -i ~/.ssh/LightsailDefaultKey-us-east-2.pem \
  tamufindr-matching-prod.tar.gz scripts/tamufindr-matching.service \
  scripts/tamufindr-matching.timer \
  ubuntu@77.113.130.242:~/tamufindr/
```

On the server, load the image and install the units:

```sh
cd ~/tamufindr
sudo docker load -i tamufindr-matching-prod.tar.gz
sudo cp tamufindr-matching.service tamufindr-matching.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start tamufindr-matching.service
sudo journalctl -u tamufindr-matching.service -n 30 --no-pager
```

Enable the schedule:

```sh
sudo systemctl enable --now tamufindr-matching.timer
sudo systemctl list-timers tamufindr-matching.timer
```

The service assumes the deployment directory is `/home/ubuntu/tamufindr`; edit its
`WorkingDirectory` if needed.

Before replacing the matching image, stop the timer and wait for any active batch
to finish. After loading the replacement image, start the timer again:

```sh
sudo systemctl stop tamufindr-matching.timer
sudo systemctl status tamufindr-matching.service
# Once the service is inactive, load the replacement image as above.
sudo systemctl start tamufindr-matching.timer
```

## Reload and Restart the timer

```sh
sudo systemctl daemon-reload
sudo systemctl restart tamufindr-matching.timer
```

## Verify the schedule

```sh
sudo systemctl list-timers tamufindr-matching.timer
```

## Stopping Production

Stop the matching timer before stopping the containers. `down` preserves the
production database; adding `-v` would delete its volume.

```sh
sudo systemctl stop tamufindr-matching.timer
sudo docker compose --env-file .env.production down
```

## Image embeddings

Apply the Prisma migration before starting the new application image. To enable
image embeddings, set these server-side values in the app's `.env.production`:

```dotenv
AWS_REGION=us-east-1
BEDROCK_IMAGE_EMBEDDING_MODEL_ID=amazon.titan-embed-image-v1
BEDROCK_IMAGE_EMBEDDING_DIMENSIONS=1024
```

The initial implementation uses the Titan Multimodal Embeddings request format
and supports 256, 384, or 1024 dimensions. Confirm model access in the selected
region and outbound HTTPS access from the app container. Set
`AWS_BEARER_TOKEN_BEDROCK` in your local `.env.local` and in the deployment
host's `.env.production` to the Bedrock API key issued by the AWS account
that runs inference. The key must authorize invocation of the configured
model. Use the key's region for `AWS_REGION` if the key is region-scoped.
Compose passes the key to the app container at runtime. Recreate the app
container after rotating or replacing the key.

After deploying, submit a photo and verify the corresponding `ItemImage` row
has the configured model ID and vector length. Check application logs for
embedding failures. Failed inference leaves the photo available with empty
embedding fields. Clear the model ID and recreate the app container to disable
inference. Existing photos are kept on the current volume and are not backfilled.

The matching job blends attribute and image scores using
`MATCH_ATTRIBUTE_WEIGHT` (default `0.80`) and `MATCH_IMAGE_WEIGHT` (default
`0.20`) from `.env.production`. Set the image weight to `0` for
attribute-only scoring. Set `MATCH_LOG_LEVEL=DEBUG` to see per-pair scores in
`journalctl -u tamufindr-matching.service`. Apply the image embedding migration
before deploying the rebuilt matching image.
