FROM alpine:3.20 AS dependencies
RUN cat /proc/sys/kernel/random/uuid > /dependency

FROM dependencies AS tested
COPY check /check
RUN test "$(cat /check)" = pass && cat /proc/sys/kernel/random/uuid > /test-run

FROM alpine:3.20 AS runtime
COPY --from=tested /dependency /test-run /
COPY readiness /readiness
HEALTHCHECK --interval=1s --timeout=2s --retries=2 CMD test "$(cat /readiness)" = ready && test "$STAGE" = staging
CMD ["sleep", "86400"]
