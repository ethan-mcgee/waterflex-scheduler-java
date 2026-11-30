FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl osmium-tool coreutils python3 && rm -rf /var/lib/apt/lists/*
COPY prepare.sh /usr/local/bin/prepare-map
COPY finalize.py /usr/local/bin/finalize-map.py
COPY verify.py /usr/local/bin/verify-map.py
COPY filter_tiger.py /usr/local/bin/filter-tiger.py
COPY region.py /usr/local/bin/region-map.py
RUN chmod +x /usr/local/bin/prepare-map
ENTRYPOINT ["/usr/local/bin/prepare-map"]
