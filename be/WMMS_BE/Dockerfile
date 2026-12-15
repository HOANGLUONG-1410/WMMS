# Stage 1: Build & Publish .NET 8 Web API
FROM mcr.microsoft.com/dotnet/sdk:8.0 AS build
WORKDIR /src

COPY ["WMMS_BE.sln", "./"]
COPY ["src/WMMS.Domain/WMMS.Domain.csproj", "src/WMMS.Domain/"]
COPY ["src/WMMS.Application/WMMS.Application.csproj", "src/WMMS.Application/"]
COPY ["src/WMMS.Infrastructure/WMMS.Infrastructure.csproj", "src/WMMS.Infrastructure/"]
COPY ["src/WMMS.API/WMMS.API.csproj", "src/WMMS.API/"]

RUN dotnet restore "src/WMMS.API/WMMS.API.csproj"

COPY ["src/", "src/"]
WORKDIR "/src/src/WMMS.API"
RUN dotnet publish "WMMS.API.csproj" -c Release -o /app/publish /p:UseAppHost=false

# Stage 2: Hardened Non-Root Runtime Image
FROM mcr.microsoft.com/dotnet/aspnet:8.0 AS final
WORKDIR /app

ENV ASPNETCORE_URLS=http://+:5000
ENV ASPNETCORE_ENVIRONMENT=Production

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app/uploads/cad /app/wwwroot/uploads/products \
    && chown -R $APP_UID:$APP_UID /app

COPY --from=build --chown=$APP_UID:$APP_UID /app/publish .

USER $APP_UID
EXPOSE 5000
ENTRYPOINT ["dotnet", "WMMS.API.dll"]
